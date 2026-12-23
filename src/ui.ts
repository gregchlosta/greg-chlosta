import type { JobState } from './quest';
import { loadProgress } from './save';
import { contactLinks, ending, profile, projects, stations, type IconName, type Link, type Station } from './content';

const ICONS: Record<IconName | 'arrow' | 'close' | 'sound', string> = {
  sound:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 9.5v5h3.5L12 19V5L7.5 9.5H4Z" fill="currentColor"/><g class="waves"><path d="M15.5 9a4.2 4.2 0 0 1 0 6"/><path d="M18.3 6.3a8 8 0 0 1 0 11.4"/></g><path class="off" d="m16 9.5 5 5m0-5-5 5"/></svg>',
  mail: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>',
  phone:
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7c.1.9.4 1.8.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4c.9.3 1.8.6 2.7.7a2 2 0 0 1 1.7 2Z"/></svg>',
  linkedin:
    '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M4.98 3.5a2.5 2.5 0 1 1 0 5 2.5 2.5 0 0 1 0-5ZM3 9h4v12H3V9Zm7 0h3.8v1.7h.05c.53-1 1.83-2.05 3.77-2.05 4.03 0 4.78 2.65 4.78 6.1V21h-4v-5.5c0-1.3-.02-3-1.83-3-1.83 0-2.1 1.43-2.1 2.9V21h-4V9Z"/></svg>',
  github:
    '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M12 .5C5.65.5.5 5.65.5 12a11.5 11.5 0 0 0 7.86 10.92c.58.1.79-.25.79-.56v-2c-3.2.7-3.87-1.37-3.87-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.04-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.76 2.7 1.25 3.36.96.1-.75.4-1.25.73-1.54-2.55-.29-5.24-1.28-5.24-5.68 0-1.25.45-2.28 1.19-3.08-.12-.29-.52-1.46.11-3.04 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.77 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.58.23 2.75.11 3.04.74.8 1.19 1.83 1.19 3.08 0 4.41-2.69 5.39-5.25 5.67.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 23.5 12C23.5 5.65 18.35.5 12 .5Z"/></svg>',
  arrow: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12h14M13 6l6 6-6 6"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

function extAttrs(href: string) {
  return href.startsWith('http') ? ' target="_blank" rel="noopener noreferrer"' : '';
}

function linkHtml(l: Link) {
  return `<a class="link" href="${l.href}"${extAttrs(l.href)}>${ICONS[l.icon]}<span>${l.label}</span></a>`;
}

export interface CardInfo {
  discovered: number;
  next: { index: number; label: string } | null;
}

export interface UIHandlers {
  start(): void;
  /** Break everything again and ride from the beginning. */
  restart(): void;
  /** Watch the closing flight again. */
  ending(): void;
  travel(index: number): void;
  /** Ride to the missing part for this stop. */
  fetch(index: number): void;
  closeCard(): void;
  openContact(): void;
  hop(): void;
  sound(): void;
  classicChanged(open: boolean): void;
}

const touch = matchMedia('(pointer: coarse)').matches;

export class UI {
  handlers: UIHandlers = { start() {}, restart() {}, ending() {}, travel() {}, fetch() {}, closeCard() {}, openContact() {}, hop() {}, sound() {}, classicChanged() {} };
  classicOpen = false;
  cardOpen = false;

  private readonly intro: HTMLElement;
  private readonly card: HTMLElement;
  private readonly classic: HTMLElement;
  private readonly hint: HTMLElement;
  private readonly progressText: HTMLElement;
  private readonly toastEl: HTMLElement;
  private readonly cargo: HTMLElement;
  private jobs: JobState[] = stations.map(() => 'broken');
  private cardIndex = -1;
  private readonly dots: HTMLElement[];
  private canLeaveClassic = true;
  private toastTimer = 0;

  constructor(private readonly root: HTMLElement) {
    root.innerHTML = this.template();
    const $ = (sel: string) => root.querySelector(sel) as HTMLElement;
    this.intro = $('.intro');
    this.card = $('.card');
    this.classic = $('.classic');
    this.hint = $('.hint');
    this.progressText = $('.progress-text');
    this.toastEl = $('.toast');
    this.cargo = $('.cargo');
    this.dots = [...root.querySelectorAll<HTMLElement>('.dot')];

    root.addEventListener('click', (e) => {
      const el = (e.target as HTMLElement).closest<HTMLElement>('[data-action]');
      if (!el) return;
      switch (el.dataset.action) {
        case 'start':
          this.handlers.start();
          break;
        case 'restart':
          this.handlers.restart();
          break;
        case 'ending':
          this.handlers.ending();
          break;
        case 'classic':
          this.showClassic(true);
          break;
        case 'back':
          this.hideClassic();
          break;
        case 'contact':
          this.handlers.openContact();
          break;
        case 'close-card':
          this.handlers.closeCard();
          break;
        case 'travel':
          this.handlers.travel(Number(el.dataset.index));
          break;
        case 'fetch':
          this.handlers.fetch(Number(el.dataset.index));
          break;
        case 'sound':
          this.handlers.sound();
          break;
        case 'hop':
          this.handlers.hop();
          break;
      }
      // Drop focus so the keyboard keeps steering the bike.
      if (el instanceof HTMLButtonElement) el.blur();
    });

    addEventListener('keydown', (e) => {
      // Enter starts the ride from the intro, unless a link or other button has focus.
      if (e.key === 'Enter' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.isComposing && !this.classicOpen && !document.body.classList.contains('playing')) {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'A' || tag === 'BUTTON') return;
        e.preventDefault();
        this.handlers.start();
        return;
      }
      if (e.key.toLowerCase() === 'm' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey && !this.classicOpen && document.body.classList.contains('playing')) {
        this.handlers.sound();
        return;
      }
      if (e.key !== 'Escape') return;
      if (this.classicOpen && this.canLeaveClassic) this.hideClassic();
      else if (this.cardOpen || document.body.classList.contains('finale')) this.handlers.closeCard();
    });
  }

  private template() {
    const year = new Date().getFullYear();
    const saved = loadProgress();
    const n = saved?.fixed.length ?? 0;
    const all = stations.length;
    const keys = touch
      ? 'Tap anywhere to ride there · tap a label to visit a stop'
      : '<kbd>W</kbd><kbd>A</kbd><kbd>S</kbd><kbd>D</kbd> or arrows · <kbd>Space</kbd> hop · click to go';
    return `
      <section class="intro" aria-labelledby="intro-title">
        <div class="intro-inner term">
          <div class="term-bar" aria-hidden="true"><i></i><i></i><i></i><span>greg@calgary: ~</span></div>
          <div class="term-body">
            <p class="cmd">whoami</p>
            <h1 id="intro-title">${profile.name}</h1>
            <p class="cmd">cat about.txt</p>
            <p class="out">${profile.intro.replace('AI', '<strong>AI</strong>')}</p>
            <p class="cmd">ls ~/contact</p>
            <div class="term-links">${contactLinks.map(linkHtml).join('')}</div>
            <p class="cmd">./ride.sh <span class="comment"># ${saved ? (n === all ? `all ${all} fixed, still running` : `welcome back, ${n} of ${all} fixed`) : `${all} stops, a motorbike, no cars harmed`}</span></p>
            <div class="intro-actions">
              <button type="button" class="btn primary" data-action="start">[ ${saved ? 'continue' : 'play'} ] ${ICONS.arrow}</button>
              ${saved ? '<button type="button" class="btn ghost" data-action="restart">start over</button>' : ''}
              <button type="button" class="btn ghost" data-action="classic">cat everything.md</button>
            </div>
            <p class="keys">${keys}</p>
            <p class="cmd idle"><span class="cursor"></span></p>
          </div>
        </div>
      </section>

      <header class="hud hud-top">
        <div class="brand">
          <span class="brand-name">~/greg</span>
          <span class="brand-sub">${profile.headline} · ${profile.location.split(',')[0].toLowerCase()}</span>
        </div>
        <nav class="hud-actions" aria-label="Quick actions">
          <button type="button" class="chip sound" data-action="sound" aria-pressed="false" aria-label="Sound" title="Sound (M)">${ICONS.sound}<span aria-hidden="true">off</span></button>
          <button type="button" class="chip" data-action="contact">contact</button>
          <button type="button" class="chip" data-action="classic">text mode</button>
        </nav>
      </header>

      <div class="hud progress" role="group" aria-label="Stops discovered">
        <div class="dots">
          ${stations
            .map(
              (s, i) =>
                `<button type="button" class="dot" data-action="travel" data-index="${i}" data-label="${s.label}" style="--c:${s.color}" aria-label="Ride to ${s.label}"></button>`,
            )
            .join('')}
        </div>
        <span class="progress-text">0/${stations.length} fixed</span>
      </div>

      <div class="hud cargo" role="group" aria-label="Parts on the bike"></div>

      <p class="hud hint">${keys}</p>
      ${touch ? `<button type="button" class="hud hop" data-action="hop" aria-label="Hop">Hop</button>` : ''}

      <aside class="card" tabindex="-1" role="dialog" aria-modal="false" aria-hidden="true" aria-labelledby="card-title"></aside>
      <div class="toast" role="status" aria-live="polite"></div>
      <section class="classic" hidden aria-label="Text portfolio view">${this.classicTemplate(year)}</section>
    `;
  }

  private classicTemplate(year: number) {
    const ln = (html = '', cls = '') => `<div class="ln${cls ? ` ${cls}` : ''}">${html}</div>`;
    const short = (href: string) => href.replace(/^(https?:\/\/(www\.)?|mailto:|tel:)/, '').replace(/\/$/, '');
    const key = (k: string, v: string) => ln(`<span class="k">${k}</span><span class="mk">:</span> ${v}`);
    const sections = stations.filter((s) => s.id !== 'contact');
    const contact = stations.find((s) => s.id === 'contact')!;
    const interests = ['code', 'ai', 'motorcycles', 'cars', 'mtb', 'fixing-things']
      .map((i) => `<span class="str">${i}</span>`)
      .join('<span class="mk">, </span>');
    return `
      <div class="ed-bar">
        <span class="ed-dots" aria-hidden="true"><i></i><i></i><i></i></span>
        <span class="ed-tab">everything.md</span>
        <button type="button" class="ed-quit back" data-action="back"><span class="mk">:</span>q <span class="ed-quit-sub">back to the game</span></button>
      </div>
      <article class="buffer">
        ${ln('---', 'mk')}
        ${key('name', `<span class="str">${profile.name}</span>`)}
        ${key('site', `<a href="${profile.site}">${short(profile.site)}</a>`)}
        ${key('location', `<span class="str">${profile.location}</span>`)}
        ${key('interests', `<span class="mk">[</span>${interests}<span class="mk">]</span>`)}
        ${contactLinks.map((l) => key(l.icon === 'mail' ? 'email' : l.icon, `<a href="${l.href}"${extAttrs(l.href)}>${l.href.startsWith('http') ? short(l.href) : l.label}</a>`)).join('')}
        ${ln('---', 'mk')}
        ${ln()}
        <h1 class="ln md-h1"><span class="mk"># </span>${profile.name}</h1>
        ${ln()}
        <p class="ln">${profile.intro}</p>
        ${sections
          .map(
            (s) => `
          ${ln()}
          <h2 class="ln md-h2" style="--c:${s.color}"><span class="mk">## </span>${s.title}</h2>
          ${ln(`&lt;!-- ${s.tag.toLowerCase()} --&gt;`, 'cm')}
          <p class="ln">${s.text}</p>`,
          )
          .join('')}
        ${ln()}
        <h2 class="ln md-h2" style="--c:${contact.color}"><span class="mk">## </span>${contact.title}</h2>
        ${ln()}
        <p class="ln">${contact.text}</p>
        ${ln()}
        ${contactLinks
          .map((l) => ln(`<span class="mk">- [</span><a href="${l.href}"${extAttrs(l.href)}>${l.label}</a><span class="mk">](</span><span class="url">${short(l.href)}</span><span class="mk">)</span>`))
          .join('')}
        ${ln()}
        ${ln(`&lt;!-- © ${year} ${profile.name} · made with three.js and too much coffee --&gt;`, 'cm')}
        ${ln('<span class="cursor"></span>')}
        <div class="tildes" aria-hidden="true">~<br />~<br />~</div>
      </article>
      <div class="ed-status" aria-hidden="true">
        <span class="mode">NORMAL</span>
        <span>everything.md</span>
        <span class="ed-status-r">markdown · utf-8 · ${sections.length + 1} sections</span>
      </div>`;
  }

  hideIntro() {
    document.body.classList.add('playing');
    this.intro.setAttribute('aria-hidden', 'true');
    this.intro.inert = true;
  }

  openCard(s: Station, index: number, info: CardInfo) {
    this.cardOpen = true;
    document.body.classList.add('card-open');
    this.dots.forEach((d, i) => d.classList.toggle('active', i === index));
    this.card.style.setProperty('--c', s.color);
    this.card.innerHTML = `
      <button type="button" class="card-close" data-action="close-card" aria-label="Close">${ICONS.close}</button>
      <p class="tag"><span class="tag-dot"></span>// ${s.tag} <span class="tag-count">[${index + 1}/${stations.length}]</span></p>
      <h2 id="card-title">${s.title}</h2>
      <p class="blurb">${s.text}</p>
      <div class="job"></div>
      ${s.links ? `<div class="links">${s.links.map(linkHtml).join('')}</div>` : ''}
      ${
        info.next
          ? `<button type="button" class="next" data-action="travel" data-index="${info.next.index}">next: ${info.next.label} ${ICONS.arrow}</button>`
          : ''
      }`;
    this.cardIndex = index;
    this.renderJob();
    this.card.setAttribute('aria-hidden', 'false');
    this.card.classList.remove('show');
    void this.card.offsetWidth; // restart the entrance animation
    this.card.classList.add('show');
  }

  /** The closing card, over the flight across the finished valley. */
  openEnding() {
    this.cardOpen = true;
    this.cardIndex = -1;
    document.body.classList.add('card-open');
    this.card.style.setProperty('--c', 'var(--green)');
    this.card.innerHTML = `
      <button type="button" class="card-close" data-action="close-card" aria-label="Close">${ICONS.close}</button>
      <p class="tag"><span class="tag-dot"></span>// ${ending.tag} <span class="tag-count">[${stations.length}/${stations.length}]</span></p>
      <h2 id="card-title">${ending.title}</h2>
      <p class="blurb">${ending.text}</p>
      ${
        projects.length
          ? `<h3 class="projects-title">Things I've built</h3><ul class="projects">${projects
              .map((p) => {
                const body = `<strong>${p.title}</strong><span>${p.text}</span>`;
                return `<li>${p.href ? `<a href="${p.href}"${extAttrs(p.href)}>${body}</a>` : `<div>${body}</div>`}</li>`;
              })
              .join('')}</ul>`
          : ''
      }
      <div class="links">${contactLinks.map(linkHtml).join('')}</div>
      <button type="button" class="next" data-action="close-card">keep riding ${ICONS.arrow}</button>
      <button type="button" class="restart" data-action="restart">start over</button>`;
    this.card.setAttribute('aria-hidden', 'false');
    this.card.scrollTop = 0;
    this.card.classList.add('show');
    this.card.focus({ preventScroll: true });
  }

  /** Clears the screen for the closing flight. */
  setFinale(on: boolean) {
    document.body.classList.toggle('finale', on);
    if (on) this.toastEl.classList.remove('show');
  }

  closeCard() {
    this.cardOpen = false;
    document.body.classList.remove('card-open');
    this.dots.forEach((d) => d.classList.remove('active'));
    this.card.classList.remove('show');
    this.card.setAttribute('aria-hidden', 'true');
  }

  setSound(on: boolean) {
    const b = this.root.querySelector<HTMLElement>('.sound')!;
    b.setAttribute('aria-pressed', String(on));
    b.querySelector('span')!.textContent = on ? 'on' : 'off';
  }

  setProgress(discovered: boolean[]) {
    discovered.forEach((d, i) => this.dots[i].classList.toggle('done', d));
  }

  setJobs(jobs: JobState[]) {
    this.jobs = jobs;
    const n = jobs.filter((j) => j === 'fixed').length;
    this.progressText.textContent = n === jobs.length ? 'all fixed!' : `${n}/${jobs.length} fixed`;
    jobs.forEach((j, i) => this.dots[i].classList.toggle('fixed', j === 'fixed'));
    this.cargo.innerHTML = stations
      .map((s, i) =>
        jobs[i] === 'carrying'
          ? `<button type="button" data-action="travel" data-index="${i}" style="--c:${s.color}" aria-label="Take the ${s.job.part} to ${s.label}">${s.job.part} ${ICONS.arrow}</button>`
          : '',
      )
      .join('');
    this.renderJob();
  }

  /** The repair status line inside the open card. */
  private renderJob() {
    const el = this.card.querySelector<HTMLElement>('.job');
    if (!el) return;
    const { job } = stations[this.cardIndex];
    const state = this.jobs[this.cardIndex];
    el.className = `job ${state}`;
    el.innerHTML =
      state === 'fixed'
        ? `<span class="job-tag">fixed</span> ${job.fixed}`
        : state === 'fixing'
          ? `<span class="job-tag">fixing</span> Fitting the ${job.part}...`
          : `<span class="job-tag">broken</span> ${job.broken}${
              state === 'broken' ? ` <button type="button" data-action="fetch" data-index="${this.cardIndex}">find the ${job.part}</button>` : ''
            }`;
  }

  hideHint() {
    this.hint.classList.add('gone');
  }

  showClassic(canLeave: boolean) {
    this.canLeaveClassic = canLeave;
    this.classic.hidden = false;
    this.intro.setAttribute('aria-hidden', 'true');
    this.intro.inert = true;
    this.classic.querySelector<HTMLElement>('.back')!.hidden = !canLeave;
    this.classic.querySelector('.buffer')!.scrollTop = 0;
    this.classicOpen = true;
    this.handlers.classicChanged(true);
  }

  hideClassic() {
    this.classic.hidden = true;
    if (!document.body.classList.contains('playing')) {
      this.intro.removeAttribute('aria-hidden');
      this.intro.inert = false;
    }
    this.classicOpen = false;
    this.handlers.classicChanged(false);
  }

  toast(html: string, ms = 5000) {
    this.toastEl.innerHTML = html;
    this.toastEl.classList.add('show');
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => this.toastEl.classList.remove('show'), ms);
  }

  confetti() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const layer = document.createElement('div');
    layer.className = 'confetti';
    const colors = stations.map((s) => s.color);
    for (let i = 0; i < 110; i++) {
      const piece = document.createElement('i');
      piece.style.left = `${Math.random() * 100}%`;
      piece.style.background = colors[i % colors.length];
      piece.style.animationDelay = `${Math.random() * 0.6}s`;
      piece.style.animationDuration = `${2.4 + Math.random() * 1.8}s`;
      piece.style.setProperty('--drift', `${(Math.random() - 0.5) * 240}px`);
      piece.style.setProperty('--spin', `${(Math.random() - 0.5) * 1440}deg`);
      layer.appendChild(piece);
    }
    this.root.appendChild(layer);
    setTimeout(() => layer.remove(), 5000);
  }
}
