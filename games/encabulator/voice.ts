/**
 * voice — the voice: the opt-in speech channel behind the SAM seam.
 * Produces: the Voice adapter (speechSynthesis, off by default) with the interface the real SAM integration would take over.
 * Consumes: the browser's speechSynthesis and the terminal lines it reads — sam-js stays out by license (see games/encabulator/README.md).
 */

/** The opt-in speechSynthesis adapter (voice off by default; a screen reader is a speech channel too). */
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
