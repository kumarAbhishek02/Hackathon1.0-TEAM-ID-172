import { Component, computed, input } from '@angular/core';
import { User } from './models';

@Component({
  selector: 'app-avatar',
  host: { '[style.--avatar-size.px]': 'size()' },
  template: `
    <span class="avatar" aria-hidden="true" [style.background-color]="background()">
      @if (person().avatar) {
        <img [src]="person().avatar" alt="" (error)="$any($event.target).hidden = true">
      }
      {{ initials() }}
    </span>
  `,
  styles: `
    :host { display: inline-flex; flex: 0 0 auto; vertical-align: middle; }
    .avatar {
      position: relative;
      display: grid;
      place-items: center;
      width: var(--avatar-size, 40px);
      height: var(--avatar-size, 40px);
      overflow: hidden;
      border-radius: 50%;
      font-size: max(10px, calc(var(--avatar-size, 40px) * .32));
      font-weight: 700;
      line-height: 1;
      color: #204335;
      border: 1px solid #17392c0d;
    }
    img { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover; }
  `,
})
export class AvatarComponent {
  readonly person = input.required<User>();
  readonly size = input(40);
  readonly initials = computed(() => this.person().name.trim().split(/\s+/).slice(0, 2)
    .map((name) => Array.from(name)[0]?.toUpperCase()).join(''));
  readonly background = computed(() => {
    const colors = ['#d6e7d7', '#eadacc', '#dcdcf2', '#cee5e7', '#efe0c3'];
    const index = Array.from(this.person().id).reduce((sum, char) => sum + char.charCodeAt(0), 0);
    return this.person().color ?? colors[index % colors.length];
  });
}
