import {
  afterNextRender, Component, computed, ElementRef, inject, Injector, input, OnDestroy,
  OnInit, output, signal, viewChild,
} from '@angular/core';
import { AvatarComponent } from './avatar.component';
import { ApiError, chatApi } from './chat-api';
import { demoPeople, demoUser, initialDemoMessages, initialDemoUnread } from './demo';
import { IconComponent } from './icon.component';
import { Conversation, Message, User } from './models';

const clock = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekday = new Intl.DateTimeFormat(undefined, { weekday: 'short' });
const shortDate = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const fullDate = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' });

function makeClientId(): string {
  // getRandomValues also works when the development server is accessed over a local network.
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

@Component({
  selector: 'app-chat',
  imports: [AvatarComponent, IconComponent],
  templateUrl: './chat.component.html',
  styleUrl: './chat.component.css',
})
export class ChatComponent implements OnInit, OnDestroy {
  readonly user = input.required<User>();
  readonly isDemo = input(false);
  readonly leave = output<void>();
  readonly createAccount = output<void>();
  readonly expired = output<void>();

  readonly tab = signal<'messages' | 'people'>('messages');
  readonly query = signal('');
  readonly activePeer = signal<User | null>(null);
  readonly messages = signal<Message[]>([]);
  readonly loading = signal(false);
  readonly hasMore = signal(false);
  readonly historyLoading = signal(false);
  readonly draft = signal('');
  readonly sending = signal(false);
  readonly error = signal('');
  readonly status = signal('');
  readonly showProfile = signal(window.matchMedia('(min-width: 1120px)').matches);
  readonly mobileThread = signal(false);
  readonly directoryLoading = signal(false);
  readonly directoryHasMore = signal(false);

  private readonly conversations = signal<Conversation[]>([]);
  private readonly people = signal<User[]>([]);
  private readonly directoryTerm = computed(() => this.query().trim().replace(/^@/, ''));
  private readonly searchTerm = computed(() => this.directoryTerm().toLowerCase());
  readonly filteredConversations = computed(() => this.conversations().filter(({ person, lastMessage }) =>
    this.matchesPerson(person) || lastMessage.text.toLowerCase().includes(this.searchTerm())));
  readonly filteredPeople = computed(() => this.isDemo()
    ? this.people().filter((person) => this.matchesPerson(person))
    : this.people());
  readonly totalUnread = computed(() => this.conversations().reduce((sum, item) => sum + item.unread, 0));

  private readonly injector = inject(Injector);
  private readonly messageScroll = viewChild<ElementRef<HTMLDivElement>>('messageScroll');
  private readonly composer = viewChild<ElementRef<HTMLTextAreaElement>>('composer');
  private readonly drafts = new Map<string, string>();
  private readonly pendingSends = new Set<string>();
  private readonly sendAttempts = new Map<string, { text: string; id: string }>();
  private readonly lastRead = new Map<string, number>();
  private readonly reading = new Set<string>();
  private demoMessages: Message[] = [];
  private demoUnread = { ...initialDemoUnread };
  private threadVersion = 0;
  private threadReady = false;
  private conversationRequest = 0;
  private directoryRequest = 0;
  private directoryRefreshAt = 0;
  private directoryTimer?: number;
  private directoryExpanded = false;
  private pollTimer?: number;
  private polling = false;
  private destroyed = false;

  ngOnInit(): void {
    if (this.isDemo()) {
      this.demoMessages = initialDemoMessages();
      this.people.set(demoPeople);
      this.updateDemoConversations();
      this.activePeer.set(demoPeople[0]);
      this.messages.set(this.demoThread(demoPeople[0].id));
      return;
    }

    void this.poll();
    this.pollTimer = window.setInterval(() => void this.poll(), 1800);
    document.addEventListener('visibilitychange', this.onVisibilityChange);
  }

  ngOnDestroy(): void {
    this.destroyed = true;
    window.clearInterval(this.pollTimer);
    window.clearTimeout(this.directoryTimer);
    document.removeEventListener('visibilitychange', this.onVisibilityChange);
  }

  changeTab(tab: 'messages' | 'people'): void {
    this.tab.set(tab);
    this.query.set('');
    this.showList();
    if (tab === 'people' && !this.isDemo()) {
      this.searchDirectory();
    }
  }

  updateQuery(value: string): void {
    const previousTerm = this.directoryTerm();
    this.query.set(value);
    if (!this.isDemo() && this.tab() === 'people' && this.directoryTerm() !== previousTerm) {
      this.searchDirectory();
    }
  }

  loadMorePeople(): void {
    const lastPerson = this.people().at(-1);
    if (!lastPerson || !this.directoryHasMore() || this.directoryLoading()) return;
    void this.refreshPeople(++this.directoryRequest, lastPerson.id).catch((error: unknown) => this.onSyncError(error));
  }

  selectPerson(person: User): void {
    this.mobileThread.set(true);
    this.tab.set('messages');
    this.query.set('');
    if (this.activePeer()?.id === person.id) {
      this.scrollToLatest();
      this.readCurrentThread();
      return;
    }

    const previous = this.activePeer();
    if (previous) this.drafts.set(previous.id, this.draft());
    const version = ++this.threadVersion;
    this.threadReady = false;
    this.activePeer.set(person);
    this.draft.set(this.drafts.get(person.id) ?? '');
    this.sending.set(this.pendingSends.has(person.id));
    this.messages.set([]);
    this.error.set('');
    this.hasMore.set(false);
    this.historyLoading.set(false);

    if (this.isDemo()) {
      this.messages.set(this.demoThread(person.id));
      this.readCurrentThread();
      this.scrollToLatest();
      return;
    }

    this.loading.set(true);
    void this.refreshThread(person.id, version);
  }

  showList(): void {
    this.mobileThread.set(false);
    if (window.matchMedia('(max-width: 1119px)').matches) this.showProfile.set(false);
  }

  toggleProfile(): void {
    this.showProfile.update((open) => !open);
  }

  async loadOlder(): Promise<void> {
    const peer = this.activePeer();
    const oldest = this.messages()[0];
    if (!peer || !oldest || this.historyLoading() || !this.hasMore()) return;

    const version = this.threadVersion;
    this.historyLoading.set(true);
    try {
      const page = await chatApi.messages(this.user().id, peer.id, oldest.id);
      if (!this.isCurrentThread(version)) return;

      const viewport = this.messageScroll()?.nativeElement;
      const oldHeight = viewport?.scrollHeight ?? 0;
      const oldTop = viewport?.scrollTop ?? 0;
      this.error.set('');
      this.hasMore.set(page.hasMore);
      this.mergeMessages(page.messages);
      afterNextRender(() => {
        if (viewport && this.isCurrentThread(version)) {
          viewport.scrollTop = oldTop + viewport.scrollHeight - oldHeight;
        }
      }, { injector: this.injector });
    } catch (error) {
      if (this.isCurrentThread(version)) this.reportError(error);
    } finally {
      if (this.isCurrentThread(version)) this.historyLoading.set(false);
    }
  }

  onComposerKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      void this.sendMessage();
    }
  }

  async sendMessage(): Promise<void> {
    const peer = this.activePeer();
    const originalDraft = this.draft();
    const text = originalDraft.trim();
    if (!peer || !text || text.length > 4000 || this.pendingSends.has(peer.id)) return;

    this.error.set('');
    if (this.isDemo()) {
      const message = {
        id: (this.demoMessages.at(-1)?.id ?? 0) + 1,
        senderId: demoUser.id,
        recipientId: peer.id,
        text,
        createdAt: new Date().toISOString(),
      };
      this.demoMessages.push(message);
      this.draft.set('');
      this.mergeMessages([message]);
      this.updateDemoConversations();
      this.scrollToLatest();
      return;
    }

    const previousAttempt = this.sendAttempts.get(peer.id);
    const clientId = previousAttempt?.text === text ? previousAttempt.id : makeClientId();
    this.sendAttempts.set(peer.id, { text, id: clientId });
    this.pendingSends.add(peer.id);
    this.sending.set(true);
    try {
      const { message } = await chatApi.send(this.user().id, peer.id, text, clientId);
      this.sendAttempts.delete(peer.id);
      if (this.drafts.get(peer.id) === originalDraft) this.drafts.delete(peer.id);
      if (!this.destroyed && this.activePeer()?.id === peer.id) {
        if (this.draft() === originalDraft) this.draft.set('');
        this.mergeMessages([message]);
        this.scrollToLatest();
        if (window.matchMedia('(pointer: fine)').matches) this.composer()?.nativeElement.focus();
      }
      if (!this.destroyed) void this.refreshConversations().catch((error: unknown) => this.onSyncError(error));
    } catch (error) {
      if (!this.destroyed && this.activePeer()?.id === peer.id) this.reportError(error);
    } finally {
      this.pendingSends.delete(peer.id);
      if (!this.destroyed && this.activePeer()?.id === peer.id) this.sending.set(false);
    }
  }

  shortTime(value: string): string {
    return clock.format(new Date(value));
  }

  sideTime(value: string): string {
    const date = new Date(value);
    const today = new Date();
    if (date.toDateString() === today.toDateString()) return this.shortTime(value);
    const weekAgo = new Date(today);
    weekAgo.setDate(today.getDate() - 6);
    weekAgo.setHours(0, 0, 0, 0);
    return date >= weekAgo ? weekday.format(date) : shortDate.format(date);
  }

  dayLabel(value: string): string {
    const date = new Date(value);
    const today = new Date();
    if (date.toDateString() === today.toDateString()) return 'Today';
    const yesterday = new Date(today);
    yesterday.setDate(today.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.getFullYear() === today.getFullYear() ? shortDate.format(date) : fullDate.format(date);
  }

  sameDay(left: string, right: string): boolean {
    return new Date(left).toDateString() === new Date(right).toDateString();
  }

  isFirstInGroup(index: number): boolean {
    if (index === 0) return true;
    const previous = this.messages()[index - 1];
    const message = this.messages()[index];
    return previous.senderId !== message.senderId || !this.sameDay(previous.createdAt, message.createdAt);
  }

  private readonly onVisibilityChange = (): void => {
    if (!document.hidden) void this.poll();
  };

  private async poll(): Promise<void> {
    if (this.polling || this.destroyed || document.hidden) return;
    this.polling = true;
    const peer = this.activePeer();
    try {
      await Promise.all([
        this.refreshConversations(),
        peer && !this.loading() ? this.refreshThread(peer.id, this.threadVersion) : undefined,
        this.shouldRefreshDirectory() ? this.refreshPeople(++this.directoryRequest) : undefined,
      ]);
      if (!this.destroyed) this.status.set('');
    } catch (error) {
      this.onSyncError(error);
    } finally {
      this.polling = false;
    }
  }

  private async refreshConversations(): Promise<void> {
    const request = ++this.conversationRequest;
    const { conversations } = await chatApi.conversations(this.user().id);
    if (!this.destroyed && request === this.conversationRequest) this.conversations.set(conversations);
  }

  private searchDirectory(): void {
    window.clearTimeout(this.directoryTimer);
    const request = ++this.directoryRequest;
    this.people.set([]);
    this.directoryHasMore.set(false);
    this.directoryExpanded = false;
    this.directoryLoading.set(true);
    this.directoryTimer = window.setTimeout(() => {
      if (this.tab() !== 'people') {
        this.directoryLoading.set(false);
        return;
      }
      void this.refreshPeople(request).catch((error: unknown) => this.onSyncError(error));
    }, 200);
  }

  private shouldRefreshDirectory(): boolean {
    return this.tab() === 'people' && !this.directoryLoading() && !this.directoryExpanded && Date.now() >= this.directoryRefreshAt;
  }

  private async refreshPeople(request: number, after?: string): Promise<void> {
    this.directoryLoading.set(true);
    try {
      const { people, hasMore } = await chatApi.people(this.user().id, this.directoryTerm(), after);
      if (!this.destroyed && request === this.directoryRequest) {
        this.people.set(after ? [...this.people(), ...people] : people);
        this.directoryHasMore.set(hasMore);
        this.directoryExpanded = Boolean(after);
      }
    } finally {
      if (!this.destroyed && request === this.directoryRequest) {
        this.directoryRefreshAt = Date.now() + 15_000;
        this.directoryLoading.set(false);
      }
    }
  }

  private async refreshThread(peerId: string, version: number): Promise<void> {
    const initial = !this.threadReady;
    const userInitiated = this.loading();
    try {
      const page = await chatApi.messages(this.user().id, peerId);
      if (!this.isCurrentThread(version)) return;

      const viewport = this.messageScroll()?.nativeElement;
      const nearBottom = !viewport || viewport.scrollHeight - viewport.scrollTop - viewport.clientHeight < 96;
      const current = this.messages();
      const pageStart = page.messages[0]?.id;
      const lastMessage = current.at(-1);
      const resetToLatest = lastMessage !== undefined && pageStart !== undefined && pageStart > lastMessage.id;
      if (initial || !current.length || resetToLatest) {
        this.hasMore.set(page.hasMore);
      }
      if (resetToLatest) this.messages.set(page.messages);
      else this.mergeMessages(page.messages);

      if (initial) this.error.set('');
      this.threadReady = true;
      if (initial || (nearBottom && current !== this.messages())) this.scrollToLatest();
      this.readCurrentThread();
    } catch (error) {
      if (!this.isCurrentThread(version)) return;
      if (!userInitiated) throw error;
      this.reportError(error);
    } finally {
      if (this.isCurrentThread(version)) this.loading.set(false);
    }
  }

  private readCurrentThread(): void {
    const peer = this.activePeer();
    if (!peer || document.hidden || (!this.mobileThread() && window.matchMedia('(max-width: 700px)').matches)) return;
    if (this.isDemo()) {
      if (this.demoUnread[peer.id]) {
        this.demoUnread[peer.id] = 0;
        this.updateDemoConversations();
      }
      return;
    }

    const through = this.messages().findLast((message) => message.senderId === peer.id)?.id;
    if (!through || through <= (this.lastRead.get(peer.id) ?? 0) || this.reading.has(peer.id)) return;
    this.reading.add(peer.id);
    void chatApi.markRead(this.user().id, peer.id, through).then(() => {
      if (this.destroyed) return;
      this.lastRead.set(peer.id, through);
      return this.refreshConversations();
    }).catch((error: unknown) => this.onSyncError(error)).finally(() => this.reading.delete(peer.id));
  }

  private mergeMessages(incoming: Message[]): void {
    const existing = new Map(this.messages().map((message) => [message.id, message]));
    const additions = incoming.filter((message) => !existing.has(message.id));
    if (!additions.length) return;
    this.messages.update((messages) => [...messages, ...additions].sort((left, right) => left.id - right.id));
  }

  private scrollToLatest(): void {
    const version = this.threadVersion;
    afterNextRender(() => {
      const viewport = this.messageScroll()?.nativeElement;
      if (viewport && this.isCurrentThread(version)) viewport.scrollTop = viewport.scrollHeight;
    }, { injector: this.injector });
  }

  private isCurrentThread(version: number): boolean {
    return !this.destroyed && version === this.threadVersion;
  }

  private matchesPerson(person: User): boolean {
    const term = this.searchTerm();
    return person.name.toLowerCase().includes(term) || person.handle.toLowerCase().includes(term);
  }

  private reportError(error: unknown): void {
    if (error instanceof ApiError && error.status === 401) this.expired.emit();
    else this.error.set(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
  }

  private onSyncError(error: unknown): void {
    if (this.destroyed) return;
    if (error instanceof ApiError && error.status === 401) this.expired.emit();
    else this.status.set('Connection interrupted. Trying again…');
  }

  private demoThread(peerId: string): Message[] {
    return this.demoMessages.filter((message) => message.senderId === peerId || message.recipientId === peerId);
  }

  private updateDemoConversations(): void {
    const conversations = demoPeople.flatMap((person) => {
      const lastMessage = this.demoThread(person.id).at(-1);
      return lastMessage ? [{ person, lastMessage, unread: this.demoUnread[person.id] ?? 0 }] : [];
    });
    this.conversations.set(conversations.sort((left, right) => right.lastMessage.id - left.lastMessage.id));
  }
}
