/**
 * IPC handlers for the renderer-drawn window controls used with the custom
 * title bar on Windows/Linux (`titleBarStyle: 'hidden'`). Each handler
 * resolves the window from the calling WebContents so it works without
 * coupling to the static main-window reference.
 */

import { BrowserWindow, ipcMain, screen } from 'electron';
import {
    WINDOW_CLOSE,
    WINDOW_GET_STATE,
    WINDOW_GET_ZOOM_LEVEL,
    WINDOW_MINIMIZE,
    WINDOW_SET_FLOATING,
    PICTURE_IN_PICTURE_ASPECT,
    PICTURE_IN_PICTURE_CLOSE,
    PICTURE_IN_PICTURE_OPEN,
    WINDOW_ZOOM_LEVEL_APPLIED,
    WINDOW_TOGGLE_FULLSCREEN,
    WINDOW_TOGGLE_MAXIMIZE,
} from '@iptvnator/shared/interfaces';
import { toggleFullScreen } from '../services/native-fullscreen-transitions';
import {
    closePictureInPicture,
    openPictureInPicture,
    setPictureInPictureAspect,
} from '../services/pip-window.service';
import {
    markZoomLevelApplied,
    readPersistedZoomLevel,
} from '../services/window-zoom-level';

interface WindowState {
    isMaximized: boolean;
    isFullScreen: boolean;
}

function getSenderWindow(
    event: Electron.IpcMainInvokeEvent
): Electron.BrowserWindow | null {
    const win = BrowserWindow.fromWebContents(event.sender);
    return win && !win.isDestroyed() ? win : null;
}

function getWindowState(win: Electron.BrowserWindow | null): WindowState {
    return {
        isMaximized: !!win?.isMaximized(),
        isFullScreen: !!win?.isFullScreen(),
    };
}

export default class WindowEvents {
    static bootstrapWindowEvents(): Electron.IpcMain {
        return ipcMain;
    }
}

ipcMain.handle(WINDOW_MINIMIZE, (event) => {
    getSenderWindow(event)?.minimize();
});

ipcMain.handle(WINDOW_TOGGLE_MAXIMIZE, (event): WindowState => {
    const win = getSenderWindow(event);

    if (!win) {
        return getWindowState(win);
    }

    // maximize()/unmaximize() complete asynchronously on Linux window
    // managers, so re-reading isMaximized() here would race. Report the
    // requested state instead; the WINDOW:STATE_CHANGED push stays the
    // authoritative update once the window manager has acted.
    const shouldMaximize = !win.isMaximized();

    if (shouldMaximize) {
        win.maximize();
    } else {
        win.unmaximize();
    }

    return {
        isMaximized: shouldMaximize,
        isFullScreen: win.isFullScreen(),
    };
});

// F11. This is the exit path from a fullscreen launch on Windows/Linux,
// where the title bar is hidden and the custom controls hide themselves
// while fullscreen. The transition tracker decides against the pending
// target while a transition (including the startup fullscreen) is still in
// flight, so two quick presses stay an enter-then-exit. Like the maximize
// toggle it reports the requested state and leaves WINDOW:STATE_CHANGED
// authoritative.
ipcMain.handle(WINDOW_TOGGLE_FULLSCREEN, (event): WindowState => {
    const win = getSenderWindow(event);

    if (!win) {
        return getWindowState(win);
    }

    return {
        isMaximized: win.isMaximized(),
        isFullScreen: toggleFullScreen(win),
    };
});

// Floating player: a small window kept above every other app, in the
// bottom-right corner of its screen. The window's own bounds, minimum size
// and full-screen ability are saved and given back when it stops floating.
interface FloatingSaved {
    bounds: Electron.Rectangle;
    minimumSize: number[];
}
const floatingWindows = new WeakMap<Electron.BrowserWindow, FloatingSaved>();
const FLOATING_WIDTH = 480;
const FLOATING_HEIGHT = 270;
const FLOATING_MARGIN = 24;

ipcMain.handle(WINDOW_SET_FLOATING, (event, enable: unknown): boolean => {
    const win = getSenderWindow(event);
    if (!win) {
        return false;
    }

    if (enable === true) {
        if (!floatingWindows.has(win)) {
            floatingWindows.set(win, {
                bounds: win.getBounds(),
                minimumSize: win.getMinimumSize(),
            });
        }
        // Element full screen then fills this window instead of the screen.
        win.setFullScreenable(false);
        win.setMinimumSize(240, 135);
        win.setAlwaysOnTop(true, 'floating');
        // No close / minimize / zoom buttons over the small video (macOS).
        if (process.platform === 'darwin') {
            win.setWindowButtonVisibility(false);
        }
        win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
        const { workArea } = screen.getDisplayMatching(win.getBounds());
        win.setBounds({
            x: workArea.x + workArea.width - FLOATING_WIDTH - FLOATING_MARGIN,
            y: workArea.y + workArea.height - FLOATING_HEIGHT - FLOATING_MARGIN,
            width: FLOATING_WIDTH,
            height: FLOATING_HEIGHT,
        });
        return true;
    }

    const saved = floatingWindows.get(win);
    floatingWindows.delete(win);
    win.setAlwaysOnTop(false);
    if (process.platform === 'darwin') {
        win.setWindowButtonVisibility(true);
    }
    win.setVisibleOnAllWorkspaces(false);
    win.setFullScreenable(true);
    if (saved) {
        const [minWidth = 0, minHeight = 0] = saved.minimumSize;
        win.setMinimumSize(minWidth, minHeight);
        win.setBounds(saved.bounds);
    }
    return false;
});

ipcMain.handle(
    PICTURE_IN_PICTURE_OPEN,
    (_event, sessionId: unknown, title: unknown, origin: unknown): boolean =>
        typeof sessionId === 'string' && sessionId.length > 0
            ? openPictureInPicture(
                  sessionId,
                  typeof title === 'string' ? title : '',
                  origin && typeof origin === 'object' ? origin : null
              )
            : false
);

ipcMain.handle(PICTURE_IN_PICTURE_ASPECT, (_event, ratio: unknown) => {
    if (typeof ratio === 'number') {
        setPictureInPictureAspect(ratio);
    }
});

ipcMain.handle(PICTURE_IN_PICTURE_CLOSE, (_event, backToApp: unknown) => {
    closePictureInPicture(backToApp === true);
});

// win.close() (instead of app.quit()) so the window's 'close' handler still
// persists the window bounds before shutdown.
ipcMain.handle(WINDOW_CLOSE, (event) => {
    getSenderWindow(event)?.close();
});

ipcMain.handle(WINDOW_GET_STATE, (event): WindowState => {
    return getWindowState(getSenderWindow(event));
});

// Answered synchronously (`returnValue`) so the preload has the level before
// the document is parsed and can apply it at DOMContentLoaded, ahead of the
// first Angular paint.
ipcMain.on(WINDOW_GET_ZOOM_LEVEL, (event) => {
    event.returnValue = readPersistedZoomLevel();
});

// The preload applied the level with webFrame.setZoomLevel: from here on the
// sender's getZoomLevel() is the app's value and may be persisted. Ownership
// waits for this acknowledgement rather than the request above, so a close
// between the two cannot save Chromium's per-URL default over the user's level.
ipcMain.on(WINDOW_ZOOM_LEVEL_APPLIED, (event) => {
    markZoomLevelApplied(event.sender);
});
