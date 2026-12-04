import { afterNextRender, Component, ElementRef, inject, Injector, OnInit, signal, viewChild } from '@angular/core';
import { ApiError, chatApi } from './chat-api';
import { ChatComponent } from './chat.component';
import { demoUser } from './demo';
import { IconComponent } from './icon.component';
import { User } from './models';

type AuthMode = 'login' | 'register';

@Component({
  selector: 'app-root',
  imports: [ChatComponent, IconComponent],
  templateUrl: './app.component.html',
  styleUrl: './app.component.css',
})
export class AppComponent implements OnInit {
  readonly user = signal<User | null>(null);
  readonly restoring = signal(true);
  readonly authMode = signal<AuthMode>('login');
  readonly authError = signal('');
  readonly authPending = signal(false);
  readonly showPassword = signal(false);
  readonly sessionNotice = signal('');
  readonly demoUser = demoUser;

  private readonly authDialog = viewChild.required<ElementRef<HTMLDialogElement>>('authDialog');
  private readonly authForm = viewChild.required<ElementRef<HTMLFormElement>>('authForm');
  private readonly injector = inject(Injector);
  private signingOut = false;

  async ngOnInit(): Promise<void> {
    try {
      const { user } = await chatApi.session();
      this.user.set(user);
    } catch {
      // The sample workspace remains available if the account server cannot be reached.
    } finally {
      this.restoring.set(false);
    }
  }

  openAuth(mode: AuthMode, message = ''): void {
    this.authForm().nativeElement.reset();
    this.changeMode(mode);
    this.authError.set(message);
    if (!this.authDialog().nativeElement.open) this.authDialog().nativeElement.showModal();
    afterNextRender(() => {
      if (this.authDialog().nativeElement.open) this.authForm().nativeElement.querySelector('input')?.focus();
    }, { injector: this.injector });
  }

  closeAuth(): void {
    if (!this.authPending()) this.authDialog().nativeElement.close();
  }

  changeMode(mode: AuthMode): void {
    this.authMode.set(mode);
    this.authError.set('');
    this.showPassword.set(false);
    const password = this.authForm().nativeElement.elements.namedItem('password');
    if (password instanceof HTMLInputElement) password.value = '';
  }

  preventCloseWhilePending(event: Event): void {
    if (this.authPending()) event.preventDefault();
  }

  async submitAuth(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    if (this.authPending()) return;

    const fields = new FormData(this.authForm().nativeElement);
    const name = String(fields.get('name') ?? '').trim();
    const email = String(fields.get('email') ?? '').trim();
    const password = String(fields.get('password') ?? '');
    this.authPending.set(true);
    this.authError.set('');
    try {
      const { user } = this.authMode() === 'register'
        ? await chatApi.register(name, email, password)
        : await chatApi.login(email, password);
      this.user.set(user);
      this.sessionNotice.set('');
      this.authDialog().nativeElement.close();
      this.authForm().nativeElement.reset();
    } catch (error) {
      this.authError.set(error instanceof Error ? error.message : 'Could not continue. Try again.');
    } finally {
      this.authPending.set(false);
    }
  }

  async logout(): Promise<void> {
    const user = this.user();
    if (this.signingOut || !user) return;
    this.signingOut = true;
    this.sessionNotice.set('');
    try {
      await chatApi.logout(user.id);
      this.user.set(null);
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) this.expireSession();
      else this.sessionNotice.set(error instanceof Error ? error.message : 'Could not log out. Try again.');
    } finally {
      this.signingOut = false;
    }
  }

  expireSession(): void {
    if (!this.user()) return;
    this.user.set(null);
    this.openAuth('login', 'Your session ended. Log in to continue.');
  }
}
