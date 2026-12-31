/**
 * panel — the machine panel: the skeuomorphic view layer.
 * Produces: the Panel view (four dials, the needle meters with their amber bins, the readout, the side-fumble bar, the LED column) from PanelHost state.
 * Consumes: the page fragment's DOM and lattice.ts's tables — pure DOM + CSS transforms, no canvas, no Phaser, no game state of its own.
 */

import { CHANNELS, DETENTS, DIALS } from './lattice.js';
import type { Probe } from './lattice.js';

/** What the panel's controls call when touched. */
export interface PanelHost {
    /** A dial button was pressed: step that dial one detent. */
    onDialStep(dial: number): void;
    /** CHECK: probe the lattice without committing. */
    onCheck(): void;
    /** FOLD: commit the current dials. */
    onFold(): void;
}

/** Resolves one required element from the fragment (throws on a broken page). */
function must<T extends Element>(root: ParentNode, selector: string): T {
    const found = root.querySelector(selector);
    if (found === null) throw new Error(`encabulator: fragment is missing ${selector}`);
    // the caller's selector decides the element type; the fragment is static
    return found as T;
}

/** Builds the 16 tick marks and the needle inside one meter face. */
function buildMeterFace(face: HTMLElement): { ticks: HTMLElement[]; needle: HTMLElement } {
    const ticks: HTMLElement[] = [];
    for (let i = 0; i < DETENTS; i++) {
        const tick = document.createElement('div');
        tick.className = 'tick';
        tick.style.transform = `rotate(${-60 + (120 * i) / (DETENTS - 1)}deg)`;
        face.appendChild(tick);
        ticks.push(tick);
    }
    const needle = document.createElement('div');
    needle.className = 'needle';
    needle.style.transform = 'rotate(-60deg)';
    face.appendChild(needle);
    return { ticks, needle };
}

/** The panel view: renders the machine from the state the session hands it. */
export class Panel {
    private readonly machine: HTMLElement;
    private readonly dialVals: HTMLElement[] = [];
    private readonly dialTicks: HTMLElement[][] = [];
    private readonly dialButtons: HTMLButtonElement[] = [];
    private readonly needles: HTMLElement[] = [];
    private readonly meterTicks: HTMLElement[][] = [];
    private readonly meterReads: HTMLElement[] = [];
    private readonly leds: HTMLElement[] = [];
    private readonly output: HTMLElement;
    private readonly target: HTMLElement;
    private readonly sfi: HTMLElement;
    private readonly sfiFill: HTMLElement;
    private readonly chipMode: HTMLElement;
    private readonly chipOrbit: HTMLElement;
    private readonly chipStreak: HTMLElement;
    private readonly chipTrem: HTMLElement;

    constructor(root: HTMLElement, host: PanelHost) {
        this.machine = must<HTMLElement>(root, '#machine');
        this.output = must<HTMLElement>(root, '#ro-output');
        this.target = must<HTMLElement>(root, '#ro-target');
        this.sfi = must<HTMLElement>(root, '#ro-sfi');
        this.sfiFill = must<HTMLElement>(root, '#sfi-bar i');
        this.chipMode = must<HTMLElement>(root, '#chip-mode');
        this.chipOrbit = must<HTMLElement>(root, '#chip-orbit');
        this.chipStreak = must<HTMLElement>(root, '#chip-streak');
        this.chipTrem = must<HTMLElement>(root, '#chip-trem');

        for (let i = 0; i < DIALS.length; i++) {
            const button = must<HTMLButtonElement>(root, `.dial[data-dial="${i}"]`);
            this.dialButtons.push(button);
            this.dialVals.push(must<HTMLElement>(button, '.dial-val'));
            const tickRow = must<HTMLElement>(button, '.dial-ticks');
            const ticks: HTMLElement[] = [];
            for (let d = 0; d < DETENTS; d++) {
                const dot = document.createElement('i');
                tickRow.appendChild(dot);
                ticks.push(dot);
            }
            this.dialTicks.push(ticks);
            button.addEventListener('click', (): void => { host.onDialStep(i); });
        }

        for (let k = 0; k < CHANNELS.length; k++) {
            const meter = must<HTMLElement>(root, `.meter[data-meter="${k}"]`);
            const face = must<HTMLElement>(meter, '.meter-face');
            const built = buildMeterFace(face);
            this.needles.push(built.needle);
            this.meterTicks.push(built.ticks);
            this.meterReads.push(must<HTMLElement>(meter, '.meter-read'));
        }

        const ledRow = must<HTMLElement>(root, '#leds');
        for (const led of Array.from(ledRow.children)) {
            // children of the static fragment row are plain <i> elements
            this.leds.push(led as HTMLElement);
        }

        must<HTMLButtonElement>(root, '#btn-check').addEventListener('click', (): void => { host.onCheck(); });
        must<HTMLButtonElement>(root, '#btn-fold').addEventListener('click', (): void => { host.onFold(); });
    }

    /** Renders the current dial settings (values, tick dots, aria labels). */
    setDials(dials: number[]): void {
        for (let i = 0; i < DIALS.length; i++) {
            const v = dials[i];
            this.dialVals[i].textContent = String(v);
            this.dialButtons[i].setAttribute('aria-label', `${DIALS[i].toUpperCase()}${v} of ${DETENTS - 1} on the dial`);
            const ticks = this.dialTicks[i];
            for (let d = 0; d < DETENTS; d++) {
                ticks[d].className = d <= v ? 'on' : '';
            }
        }
    }

    /** Marks each meter's target bin (the amber tick the needle must reach). */
    setTarget(targetDigits: number[]): void {
        for (let k = 0; k < CHANNELS.length; k++) {
            const ticks = this.meterTicks[k];
            for (let d = 0; d < DETENTS; d++) {
                if (d === targetDigits[k]) ticks[d].classList.add('tgt');
                else ticks[d].classList.remove('tgt');
            }
        }
    }

    /** Renders one probe: needles, per-meter readouts, LEDs, the readout block. */
    setProbe(probe: Probe): void {
        for (let k = 0; k < CHANNELS.length; k++) {
            const a = probe.activations[k];
            this.needles[k].style.transform = `rotate(${-60 + 120 * a}deg)`;
            const digit = parseInt(probe.output.charAt(k), 16);
            const tgt = probe.targetDigits[k];
            const near = Math.abs(digit - tgt) === 1;
            const read = this.meterReads[k];
            read.textContent = `${Math.round(a * 100)}% · bin ${digit} · tgt ${tgt}`;
            read.classList.remove('lock', 'track');
            if (probe.inBin[k]) read.classList.add('lock');
            else if (near) read.classList.add('track');
            const led = this.leds[k];
            led.className = probe.inBin[k] ? 'lock' : (near ? 'track' : '');
        }
        this.output.textContent = probe.output;
        this.sfi.textContent = String(probe.sideFumble);
        this.sfiFill.style.width = `${probe.sideFumble}%`;
        this.machine.setAttribute('aria-label', `Encabulator machine panel. Output ${probe.output}. Side-fumble ${probe.sideFumble}.`);
    }

    /** Writes the target string into the readout block. */
    setTargetString(target: string): void {
        this.target.textContent = target;
    }

    /** Renders the status chips. */
    setChips(mode: string, orbit: number, streak: number, tremmies: number): void {
        this.chipMode.textContent = mode;
        this.chipMode.classList.toggle('hot', mode !== 'DAILY');
        this.chipOrbit.textContent = `ORBIT ${orbit}/48`;
        this.chipStreak.textContent = `STREAK ${streak}`;
        this.chipTrem.textContent = `TREMMIES ${tremmies}`;
    }

    /** Plays the fold (green) or unfurl (red shake) machine animation. */
    flash(ok: boolean): void {
        const cls = ok ? 'folded' : 'unfurled';
        this.machine.classList.remove('folded', 'unfurled');
        // restart the animation even on back-to-back folds
        void this.machine.offsetWidth;
        this.machine.classList.add(cls);
        window.setTimeout((): void => { this.machine.classList.remove(cls); }, 1000);
    }
}
