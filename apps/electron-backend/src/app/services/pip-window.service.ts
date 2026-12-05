/**
 * Picture-in-picture window for the frame-copy embedded MPV player.
 *
 * A small borderless window kept above every other app that shows the same
 * session's frames: the helper writes each picture into shared memory and
 * this window's preload frame pump reads it like the main window does, so
 * the film keeps playing (one decoder, one sound output) while the main
 * window stays usable. One picture-in-picture window at a time.
 */
import { BrowserWindow, screen } from 'electron';
import { join } from 'path';
import {
    PICTURE_IN_PICTURE_CLOSED,
    PICTURE_IN_PICTURE_OPENED,
    PICTURE_IN_PICTURE_RETURN,
} from '@iptvnator/shared/interfaces';
import App, { getMainWindowWebPreferences } from '../app';

const WIDTH = 480;
const HEIGHT = 270;
const MARGIN = 24;

let pipWindow: BrowserWindow | null = null;
let pipSessionId: string | null = null;
/** Where the film came from (page + film identity), sent back on return. */
let pipOrigin: unknown = null;
// Set when the player page closed while the film played here: the film is
// then this window's alone and stops when it closes.
let disposeOnClose: (() => void) | null = null;

/**
 * The player page wants to stop `sessionId`. While this window shows it,
 * the film keeps playing here and `dispose` runs when the window closes.
 * Returns false when the caller should dispose now.
 */
export function deferSessionDisposal(
    sessionId: string,
    dispose: () => void
): boolean {
    if (!getPictureInPictureWindow() || pipSessionId !== sessionId) {
        return false;
    }
    disposeOnClose = dispose;
    return true;
}

/**
 * A new film starts in the app: a film left playing here stops first,
 * completely, before the new player starts — its last updates must not
 * reach the new player.
 */
export function closeOrphanPictureInPicture(): void {
    const dispose = disposeOnClose;
    if (!dispose) {
        return;
    }
    disposeOnClose = null;
    try {
        dispose();
    } finally {
        getPictureInPictureWindow()?.close();
    }
}

export function getPictureInPictureWindow(): BrowserWindow | null {
    return pipWindow && !pipWindow.isDestroyed() ? pipWindow : null;
}

export function openPictureInPicture(
    sessionId: string,
    title: string,
    origin: unknown = null
): boolean {
    const existing = getPictureInPictureWindow();
    if (existing && pipSessionId === sessionId) {
        existing.show();
        return true;
    }
    existing?.close();

    const main = App.mainWindow;
    const display =
        main && !main.isDestroyed()
            ? screen.getDisplayMatching(main.getBounds())
            : screen.getPrimaryDisplay();
    const { workArea } = display;

    const win = new BrowserWindow({
        width: WIDTH,
        height: HEIGHT,
        x: workArea.x + workArea.width - WIDTH - MARGIN,
        y: workArea.y + workArea.height - HEIGHT - MARGIN,
        minWidth: 240,
        minHeight: 135,
        frame: false,
        resizable: true,
        fullscreenable: false,
        minimizable: false,
        maximizable: false,
        alwaysOnTop: true,
        hasShadow: true,
        backgroundColor: '#000000',
        roundedCorners: true,
        show: false,
        webPreferences: getMainWindowWebPreferences(),
    });
    win.setAlwaysOnTop(true, 'floating');
    win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    win.setAspectRatio(16 / 9);

    pipWindow = win;
    pipSessionId = sessionId;
    pipOrigin = origin;

    // On screen before the page loads: the video connects once visible.
    win.showInactive();
    win.on('closed', () => {
        if (pipWindow === win) {
            pipWindow = null;
            pipSessionId = null;
            const dispose = disposeOnClose;
            disposeOnClose = null;
            dispose?.();
        }
        const mainWindow = App.mainWindow;
        if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send(PICTURE_IN_PICTURE_CLOSED, sessionId);
        }
    });

    const mainWindow = App.mainWindow;
    if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(PICTURE_IN_PICTURE_OPENED, sessionId);
    }

    void win.loadFile(join(__dirname, 'assets', 'pip.html'), {
        query: { session: sessionId, title: title.slice(0, 200) },
    });
    return true;
}

/**
 * Gives the window the picture's shape (film, episode or channel): the
 * height is kept and the width follows, so a wide film gets wider rather
 * than flatter. The corner the window sits in stays where it is.
 */
export function setPictureInPictureAspect(ratio: number): void {
    const win = getPictureInPictureWindow();
    if (!win || !Number.isFinite(ratio) || ratio < 0.5 || ratio > 4) {
        return;
    }
    const bounds = win.getBounds();
    const { workArea } = screen.getDisplayMatching(bounds);
    let height = bounds.height;
    let width = Math.round(height * ratio);
    // Never wider than most of the screen.
    const maxWidth = Math.round(workArea.width * 0.6);
    if (width > maxWidth) {
        width = maxWidth;
        height = Math.round(width / ratio);
    }
    // Keep the right and bottom edges where they were.
    const right = bounds.x + bounds.width;
    const bottom = bounds.y + bounds.height;
    win.setAspectRatio(ratio);
    win.setBounds({
        x: Math.max(workArea.x, right - width),
        y: Math.max(workArea.y, bottom - height),
        width,
        height,
    });
}

type PositionReader = (
    sessionId: string
) => { positionSeconds: number; durationSeconds: number | null } | null;
let readPosition: PositionReader = () => null;

/** Set by the player events module (it owns the session service). */
export function setPictureInPicturePositionReader(reader: PositionReader): void {
    readPosition = reader;
}

/**
 * Closes the window; `backToApp` also brings the main window forward.
 * When the player page was left meanwhile, "back to the app" instead asks
 * the main window to reopen the film where this window is; this window
 * keeps playing until the reopened player starts (it then closes it).
 */
export function closePictureInPicture(backToApp: boolean): void {
    const main = App.mainWindow;
    if (
        backToApp &&
        disposeOnClose &&
        pipSessionId &&
        main &&
        !main.isDestroyed()
    ) {
        const position = readPosition(pipSessionId);
        main.webContents.send(PICTURE_IN_PICTURE_RETURN, {
            sessionId: pipSessionId,
            positionSeconds: position?.positionSeconds ?? 0,
            durationSeconds: position?.durationSeconds ?? null,
            origin: pipOrigin,
        });
        if (main.isMinimized()) {
            main.restore();
        }
        main.show();
        main.focus();
        return;
    }
    getPictureInPictureWindow()?.close();
    if (backToApp) {
        const main = App.mainWindow;
        if (main && !main.isDestroyed()) {
            if (main.isMinimized()) {
                main.restore();
            }
            main.show();
            main.focus();
        }
    }
}
