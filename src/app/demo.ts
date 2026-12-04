import type { Message, User } from './models';

export const demoUser: User = {
  id: 'sam',
  name: 'Sam Rivera',
  handle: 'samrivera',
  avatar: '/avatars/sam.jpg',
};

export const demoPeople: User[] = [
  { id: 'maya', name: 'Maya Chen', handle: 'mayachen', avatar: '/avatars/maya.jpg' },
  { id: 'jordan', name: 'Jordan Lee', handle: 'jordanlee', avatar: '/avatars/jordan.jpg' },
  { id: 'priya', name: 'Priya Patel', handle: 'priyapatel', avatar: '/avatars/priya.jpg' },
  { id: 'theo', name: 'Theo Martin', handle: 'theomartin', avatar: '/avatars/theo.jpg' },
  { id: 'nina', name: 'Nina Park', handle: 'ninapark', avatar: '/avatars/nina.jpg' },
  { id: 'alex', name: 'Alex Morgan', handle: 'alexmorgan', avatar: '/avatars/alex.jpg' },
];

export const initialDemoUnread: Readonly<Record<string, number>> = { jordan: 2, nina: 1 };

export function initialDemoMessages(): Message[] {
  const today = new Date();
  const latestDemoTime = new Date(today);
  latestDemoTime.setHours(10, 42, 0, 0);
  const morningOffset = Math.min(0, today.getTime() - latestDemoTime.getTime() - 60_000);
  const messages: Message[] = [];

  function add(peerId: string, fromMe: boolean, daysAgo: number, time: string, text: string): void {
    const [hours, minutes] = time.split(':').map(Number);
    const sentAt = new Date(today);
    sentAt.setDate(sentAt.getDate() - daysAgo);
    sentAt.setHours(hours, minutes, 0, 0);
    if (daysAgo === 0) {
      sentAt.setTime(sentAt.getTime() + morningOffset);
    }
    messages.push({
      id: messages.length + 1,
      senderId: fromMe ? demoUser.id : peerId,
      recipientId: fromMe ? peerId : demoUser.id,
      text,
      createdAt: sentAt.toISOString(),
    });
  }

  add('alex', true, 5, '16:18', 'I sent the photos over. The one by the window is my favorite.');
  add('nina', false, 3, '12:24', 'I found that book we talked about!');
  add('theo', false, 2, '18:14', 'That playlist is so good.');
  add('priya', true, 1, '14:16', 'Thanks for sending this over!');
  add('maya', false, 1, '17:48', 'Hey Sam! Are you free this weekend?');
  add('maya', true, 1, '18:02', 'I am! What did you have in mind?');
  add('jordan', false, 0, '10:09', 'I’m grabbing tickets for Friday.');
  add('maya', false, 0, '10:14', 'I found a little café on Willow Street. Want to try it on Saturday? ☕');
  add('maya', true, 0, '10:18', 'That sounds perfect. How does 11 work for you?');
  add('jordan', false, 0, '10:24', 'I can save you a spot if you’re in.');
  add('maya', false, 0, '10:37', '11 is perfect. I’ll grab us a table outside.');
  add('maya', false, 0, '10:42', 'See you Saturday! 🌿');

  return messages;
}
