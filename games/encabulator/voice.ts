// ENCABULATOR EMULATOR - the voice
//
// The design calls for SAM, the 1982 Software Automatic Mouth, reading the
// terminal. That integration is deliberately NOT shipped here: sam-js (the
// browser port) is abandonware whose author explicitly releases it under no
// open license ("use it at your own risk"), so vendoring it into a GPL-3.0
// tree is a licensing decision, not a code decision. This module is the seam:
// a speechSynthesis adapter with the same interface, zero dependencies, so
// swapping in sam-js later is a one-file change plus a page-shell script tag
// plus a deliberate license call.
//
// Opt-in only (voice off by default): a screen reader is a speech channel
// too, and the rule "no information by voice alone" holds regardless - every
// spoken line is already a terminal line.

export class Voice {
    private enabled: boolean;

    constructor(enabled: boolean) {
        this.enabled = enabled && typeof window.speechSynthesis !== 'undefined';
    }

    /** Speaks one line (queued lines replace each other; the log stays). */
    speak(text: string): void {
        if (!this.enabled || typeof window.speechSynthesis === 'undefined') return;
        try {
            window.speechSynthesis.cancel();
            const utter = new SpeechSynthesisUtterance(text);
            // the retro register: low, slow, flat. SAM's accent is not
            // reproducible with the platform voices; the intent is.
            utter.rate = 0.9;
            utter.pitch = 0.6;
            utter.volume = 0.9;
            window.speechSynthesis.speak(utter);
        } catch {
            // speech is garnish: a failed utterance must never take the game down
        }
    }

    /** Turns the voice on or off. */
    setEnabled(on: boolean): void {
        this.enabled = on && typeof window.speechSynthesis !== 'undefined';
        if (!on && typeof window.speechSynthesis !== 'undefined') window.speechSynthesis.cancel();
    }

    /** Whether the voice currently speaks. */
    isEnabled(): boolean {
        return this.enabled;
    }
}
