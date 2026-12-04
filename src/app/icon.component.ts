import { Component, input } from '@angular/core';

@Component({
  selector: 'app-icon',
  styles: ':host { display: inline-grid; place-items: center; flex-shrink: 0; vertical-align: middle; line-height: 0; }',
  template: `
    <svg aria-hidden="true" [attr.width]="size()" [attr.height]="size()" viewBox="0 0 24 24"
      fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
      @switch (name()) {
        @case ('logo') {
          <path fill="currentColor" stroke="none" d="M21.4 2.5c-10.7.2-16.9 4.2-16.9 11 0 4 2.8 6.3 6.5 6.3 6.7 0 10.4-6.4 10.4-17.3Z"/>
          <path stroke="#17392e" stroke-width="1.55" d="M6 18.8c1.6-3.4 4.4-6.5 8.8-9.5"/>
          <path stroke-width="1.55" d="M3.3 21.5c.6-1.2 1.2-2.2 1.8-2.9"/>
        }
        @case ('message') { <path d="M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l1.6-3.2A8.5 8.5 0 1 1 21 11.5Z"/><path d="M8.5 11.5h7"/> }
        @case ('users') { <circle cx="9" cy="8" r="3"/><path d="M3 20v-2a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v2M16 5a3 3 0 0 1 0 6m5 9v-2a4 4 0 0 0-3-3.9"/> }
        @case ('logout') { <path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4m6-12 4 4-4 4m-6-4h10"/> }
        @case ('login') { <path d="M14 4h4a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2h-4M9 8l4 4-4 4m-5-4h9"/> }
        @case ('plus') { <path d="M12 5v14M5 12h14"/> }
        @case ('search') { <circle cx="10.8" cy="10.8" r="6.1"/><path d="m15.3 15.3 4.1 4.1"/> }
        @case ('x') { <path d="m6 6 12 12M18 6 6 18"/> }
        @case ('arrow-left') { <path d="m12 5-7 7 7 7M5 12h14"/> }
        @case ('panel') { <rect x="3.5" y="4.5" width="17" height="15" rx="2.4"/><path d="M14.5 4.5v15"/> }
        @case ('send') { <path d="m3.5 4 17 8-17 8 3-8-3-8Zm3 8H15"/> }
        @case ('lock') { <rect x="5" y="10.5" width="14" height="10" rx="2"/><path d="M8 10.5V7a4 4 0 0 1 8 0v3.5M12 14.5v2"/> }
        @case ('check') { <path d="m5 12 4 4L19 6"/> }
        @case ('info') { <circle cx="12" cy="12" r="9"/><path d="M12 11.5v5m0-9v.1"/> }
        @case ('chevron-right') { <path d="m9 6 6 6-6 6"/> }
        @case ('chevron-down') { <path d="m6 9 6 6 6-6"/> }
        @case ('eye') { <path d="M2.5 12s3.1-6 9.5-6 9.5 6 9.5 6-3.1 6-9.5 6-9.5-6-9.5-6Z"/><circle cx="12" cy="12" r="2.5"/> }
        @case ('eye-off') { <path d="m3 3 18 18M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 9.5 6 9.5 6a14 14 0 0 1-2.7 3.3m-3.1 2.1c-1.1.4-2.3.6-3.7.6-6.4 0-9.5-6-9.5-6A13 13 0 0 1 6 8.2m4.2 2a2.5 2.5 0 0 0 3.6 3.6"/> }
      }
    </svg>
  `,
})
export class IconComponent {
  readonly name = input.required<string>();
  readonly size = input(24);
}
