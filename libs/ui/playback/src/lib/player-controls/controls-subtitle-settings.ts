import { normalizeSecondarySubtitleLayout } from '@iptvnator/shared/interfaces';
import type {
    PlayerController,
    PlayerSubtitleStyle,
    SecondarySubtitleLayout,
} from './player-controls.model';
import { clampSubtitleDelay } from './subtitle-style';

export interface ControlsSubtitleSettingsDeps {
    controller: () => PlayerController;
    /** Reveal without rescheduling auto-hide (menu stays open while tuning). */
    revealSticky: () => void;
}

/**
 * Owns the delay/size/color interactions of the subtitle popover: guard on the
 * capability, keep the controls revealed, clamp, and forward the command. The
 * popover intentionally stays open — these settings are tuned iteratively
 * against the running video.
 */
export class ControlsSubtitleSettings {
    constructor(private readonly deps: ControlsSubtitleSettingsDeps) {}

    adjustDelay(deltaSeconds: number): void {
        const controller = this.deps.controller();
        this.applyDelay(
            controller.state().subtitleDelaySeconds + deltaSeconds
        );
    }

    resetDelay(): void {
        this.applyDelay(0);
    }

    setSize(sizePercent: number): void {
        const controller = this.deps.controller();
        this.applyStyle({ ...controller.state().subtitleStyle, sizePercent });
    }

    setColor(color: string | null): void {
        const controller = this.deps.controller();
        this.applyStyle({ ...controller.state().subtitleStyle, color });
    }

    /** Second subtitle: -1 = off. */
    secondaryTrack(trackId: number): void {
        this.applySecondary((c) => c.commands.setSecondarySubtitleTrack?.(trackId));
    }

    removeSaved(savedId: string): void {
        const controller = this.deps.controller();
        if (!controller.capabilities().savedSubtitles) {
            return;
        }
        this.deps.revealSticky();
        controller.commands.removeSavedSubtitle?.(savedId);
    }

    loadSecondaryFile(): void {
        this.applySecondary((c) => c.commands.addSecondarySubtitleFile?.());
    }

    /** Moves the second subtitle; positive = lower on the picture. */
    moveSecondary(deltaPercent: number): void {
        this.setSecondaryLayout((layout) => ({
            ...layout,
            positionPercent: layout.positionPercent + deltaPercent,
        }));
    }

    setSecondaryPosition(positionPercent: number): void {
        this.setSecondaryLayout((layout) => ({ ...layout, positionPercent }));
    }

    setSecondarySize(sizePercent: number): void {
        this.setSecondaryLayout((layout) => ({ ...layout, sizePercent }));
    }

    /** null = the same colour as the first subtitle. */
    setSecondaryColor(color: string | null): void {
        this.setSecondaryLayout((layout) => ({ ...layout, color }));
    }

    private setSecondaryLayout(
        change: (layout: SecondarySubtitleLayout) => SecondarySubtitleLayout
    ): void {
        const layout = this.deps.controller().state().secondarySubtitle?.layout;
        if (!layout) {
            return;
        }
        const next = normalizeSecondarySubtitleLayout(change(layout));
        this.applySecondary((c) => c.commands.setSecondarySubtitleLayout?.(next));
    }

    private applySecondary(run: (controller: PlayerController) => void): void {
        const controller = this.deps.controller();
        if (!controller.capabilities().secondarySubtitles) {
            return;
        }
        this.deps.revealSticky();
        run(controller);
    }

    private applyDelay(seconds: number): void {
        const controller = this.deps.controller();
        if (!controller.capabilities().subtitleDelay) {
            return;
        }
        this.deps.revealSticky();
        controller.commands.setSubtitleDelay(clampSubtitleDelay(seconds));
    }

    private applyStyle(style: PlayerSubtitleStyle): void {
        const controller = this.deps.controller();
        if (!controller.capabilities().subtitleStyle) {
            return;
        }
        this.deps.revealSticky();
        controller.commands.setSubtitleStyle(style);
    }
}
