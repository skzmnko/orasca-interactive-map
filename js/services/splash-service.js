// Start screen ("Enter the world").
//
// The markup lives in index.html, so it is painted before any JavaScript runs.
// The map is built behind it. The button can be pressed at any time: if the
// map is not ready yet, the screen waits and opens as soon as it is.

import { AshEffect, BurnEffect, prefersReducedMotion } from './splash-effects.js';

class SplashService {
    constructor() {
        this.element = null;
        this.button = null;
        this.label = null;
        this.statusElement = null;
        this.ready = false;
        this.failed = false;
        this.entering = false;
        this.dismissed = false;
        this.ash = null;
        this.burn = null;
    }

    initialize() {
        this.element = document.getElementById('splash');
        if (!this.element) return;

        this.button = document.getElementById('splash-enter');
        this.label = this.button.querySelector('.splash-enter-label');
        this.statusElement = document.getElementById('splash-status');
        this.defaultLabel = this.label.textContent;

        // The app has started: cancel the failsafe from index.html
        this.element.dataset.started = '1';
        this.button.onclick = null;

        this.button.addEventListener('click', (event) => {
            // Do not let the click reach `document`: the detail panel would take it
            // for a click outside and close a location opened by a shared link
            event.stopPropagation();
            this.requestEnter();
        });
        // The button is the only interactive element: keep the focus on it
        this.element.addEventListener('keydown', (event) => {
            if (event.key === 'Tab') {
                event.preventDefault();
                this.button.focus();
            }
        });

        this.button.disabled = false;
        this.button.focus({ preventScroll: true });
        this.setStatus('Загрузка карты…');

        // Falling ash (skipped for people who asked the system for less motion)
        if (!prefersReducedMotion()) {
            this.ash = new AshEffect(this.element);
            this.ash.start();
        }
    }

    // Remove the screen at once (used in ?edit mode)
    skip() {
        const element = document.getElementById('splash');
        if (element) element.remove();
        this.element = null;
        this.dismissed = true;
    }

    markReady() {
        this.ready = true;
        if (!this.element || this.dismissed || this.failed) return;

        if (this.entering) {
            this.dismiss();
        } else {
            this.setStatus('');
        }
    }

    markFailed() {
        this.failed = true;
        if (!this.element || this.dismissed) return;

        this.entering = false;
        this.label.textContent = 'Обновить страницу';
        this.button.disabled = false;
        this.setStatus('Не удалось загрузить карту. Проверьте соединение.', true);
        this.button.onclick = () => window.location.reload();
    }

    requestEnter() {
        if (!this.element || this.dismissed || this.failed || this.entering) return;
        this.entering = true;

        if (this.ready) {
            this.dismiss();
        } else {
            this.button.disabled = true;
            this.label.textContent = 'Загрузка…';
        }
    }

    dismiss() {
        if (!this.element || this.dismissed) return;
        this.dismissed = true;

        const element = this.element;
        this.element = null;

        element.setAttribute('aria-hidden', 'true');

        // Hand the keyboard over to the map
        const map = document.getElementById('map');
        if (map) map.focus({ preventScroll: true });

        if (prefersReducedMotion()) {
            this.fadeOut(element);
        } else {
            // The screen stays as it is until the fire has really started;
            // if it cannot start, fade out instead
            this.burnAway(element).then(started => {
                if (!started) this.fadeOut(element);
            });
        }
    }

    fadeOut(element) {
        this.ash?.destroy();
        element.classList.add('splash-hide');

        // Remove from the DOM after the fade-out
        let removed = false;
        const remove = () => {
            if (removed) return;
            removed = true;
            element.remove();
        };
        element.addEventListener('transitionend', (event) => {
            if (event.target === element && event.propertyName === 'opacity') remove();
        });
        setTimeout(remove, 700);
    }

    // The screen burns away from the button. Resolves to false if the effect
    // cannot run (then the caller falls back to a plain fade-out).
    async burnAway(element) {
        try {
            const rect = this.button.getBoundingClientRect();
            const origin = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
            this.burn = new BurnEffect(element, origin, () => {
                this.ash?.destroy();
                element.remove();
            });
            return await this.burn.start();
        } catch (error) {
            console.warn('Burn effect failed, using fade-out:', error);
            this.burn?.cancel();
            this.burn = null;
            return false;
        }
    }

    setStatus(text, isError = false) {
        if (!this.statusElement) return;
        this.statusElement.textContent = text;
        this.statusElement.classList.toggle('splash-error', isError);
    }
}

export default new SplashService();
