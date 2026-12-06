import {
    AfterViewInit,
    ChangeDetectionStrategy,
    Component,
    computed,
    effect,
    inject,
    Injector,
    linkedSignal,
    signal,
    untracked,
} from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { MatCheckboxModule } from '@angular/material/checkbox';
import { MatIcon } from '@angular/material/icon';
import { MatProgressSpinner } from '@angular/material/progress-spinner';
import { ActivatedRoute, Router } from '@angular/router';
import { TranslatePipe, TranslateService } from '@ngx-translate/core';
import { DatabaseService } from '@iptvnator/services';
import { ContentCardComponent } from '@iptvnator/portal/shared/ui';
import { SearchLayoutComponent } from '@iptvnator/portal/shared/ui';
import {
    VodSourceResolverService,
    WorkspaceBackNavigationService,
} from '@iptvnator/portal/shared/data-access';
import {
    buildXtreamNavigationTarget,
    queryParamSignal,
    workspacePortalCommands,
} from '@iptvnator/portal/shared/util';
import { createLogger } from '@iptvnator/portal/shared/util';
import { SearchFilters } from '@iptvnator/portal/xtream/data-access';
import { XtreamStore } from '@iptvnator/portal/xtream/data-access';
import {
    ContentType,
    XtreamSearchResultItem,
} from '@iptvnator/portal/xtream/data-access';
import {
    GlobalSearchResult,
    isM3uGlobalSearchResult,
    StreamTracksResult,
} from '@iptvnator/shared/interfaces';

/** ISO 639-2 bibliographic codes files often carry → the codes Intl knows. */
const BIBLIOGRAPHIC_LANGUAGE_CODES: Record<string, string> = {
    fre: 'fra', ger: 'deu', chi: 'zho', dut: 'nld', cze: 'ces', gre: 'ell',
    rum: 'ron', per: 'fas', arm: 'hye', geo: 'kat', ice: 'isl', mac: 'mkd',
    may: 'msa', slo: 'slk', alb: 'sqi', bur: 'mya', baq: 'eus', wel: 'cym',
    tib: 'bod',
};

/** « por » → « Portuguese » in the interface language; unknown codes as they are. */
export function trackLanguageName(code: string, locale: string): string {
    const normalized = BIBLIOGRAPHIC_LANGUAGE_CODES[code] ?? code;
    // Intl.DisplayNames exists in Electron's Chromium; the TS lib here predates it.
    const DisplayNames = (
        Intl as unknown as {
            DisplayNames?: new (
                locales: string[],
                options: { type: 'language' }
            ) => { of(code: string): string | undefined };
        }
    ).DisplayNames;
    try {
        const name = DisplayNames ? new DisplayNames([locale, 'en'], { type: 'language' }).of(normalized) : undefined;
        if (name && name.toLowerCase() !== normalized.toLowerCase()) {
            return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
        }
    } catch {
        // An invalid code: shown as it is.
    }
    return code;
}

/** A track check's state for one result. */
type TrackCheck =
    | { state: 'checking' }
    | { state: 'done'; ok: true; result: Pick<StreamTracksResult, 'audio' | 'subtitles'> }
    | { state: 'done'; ok: false; reason: string };

/**
 * Successful checks, remembered on this computer (a copy's file almost never
 * changes): `playlistId:xtreamId` → its tracks and when they were read.
 * Failures are not kept — a slow panel is usually slow only for a while.
 */
const TRACK_CHECKS_STORAGE_KEY = 'iptvnator.trackChecks.v1';
const TRACK_CHECKS_KEPT = 3000;

interface StoredTrackCheck extends Pick<StreamTracksResult, 'audio' | 'subtitles'> {
    at: number;
}

export function readStoredTrackChecks(storage: Pick<Storage, 'getItem'> | undefined): Record<string, TrackCheck> {
    try {
        const raw = storage?.getItem(TRACK_CHECKS_STORAGE_KEY);
        const stored = raw ? (JSON.parse(raw) as Record<string, StoredTrackCheck>) : {};
        const checks: Record<string, TrackCheck> = {};
        for (const [key, value] of Object.entries(stored)) {
            if (Array.isArray(value?.audio) && Array.isArray(value?.subtitles)) {
                checks[key] = { state: 'done', ok: true, result: { audio: value.audio, subtitles: value.subtitles } };
            }
        }
        return checks;
    } catch {
        return {};
    }
}

/** Remembers one successful check; the oldest go past TRACK_CHECKS_KEPT. */
export function storeTrackCheck(
    storage: Pick<Storage, 'getItem' | 'setItem'> | undefined,
    key: string,
    result: Pick<StreamTracksResult, 'audio' | 'subtitles'>,
    now = Date.now()
): void {
    if (!storage) {
        return;
    }
    try {
        const raw = storage.getItem(TRACK_CHECKS_STORAGE_KEY);
        const stored: Record<string, StoredTrackCheck> = raw ? JSON.parse(raw) : {};
        stored[key] = { audio: result.audio, subtitles: result.subtitles, at: now };
        const kept = Object.entries(stored)
            .sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))
            .slice(0, TRACK_CHECKS_KEPT);
        const trimmed: Record<string, StoredTrackCheck> = {};
        for (const [k, v] of kept) {
            trimmed[k] = v;
        }
        storage.setItem(TRACK_CHECKS_STORAGE_KEY, JSON.stringify(trimmed));
    } catch {
        // Storage full or unavailable: the check is still shown, just not remembered.
    }
}

interface GlobalSearchResultGroup {
    playlistId: string;
    playlistName: string;
    items: XtreamSearchResultItem[];
}

const GLOBAL_SEARCH_PAGE_SIZE = 100;

/**
 * Render window for the in-portal (single playlist) search, which receives its
 * complete result set in one response. The window grows via the layout's
 * `nearEnd` scroll hook, mirroring the global search's paged appends.
 */
const IN_PORTAL_RESULTS_CHUNK = 60;

function groupResultsByPlaylistId(
    items: XtreamSearchResultItem[]
): GlobalSearchResultGroup[] {
    const groups = new Map<string, GlobalSearchResultGroup>();

    for (const item of items) {
        const playlistId = String(item.playlist_id ?? 'unknown');
        const playlistName = String(item.playlist_name ?? playlistId);
        const group = groups.get(playlistId) ?? {
            playlistId,
            playlistName,
            items: [],
        };
        group.items.push(item);
        groups.set(playlistId, group);
    }

    return [...groups.values()];
}

@Component({
    selector: 'app-search-results',
    changeDetection: ChangeDetectionStrategy.OnPush,
    imports: [
        ContentCardComponent,
        FormsModule,
        MatCheckboxModule,
        MatIcon,
        MatProgressSpinner,
        NgTemplateOutlet,
        SearchLayoutComponent,
        TranslatePipe,
    ],
    providers: [],
    templateUrl: './search-results.component.html',
    styleUrls: ['./search-results.component.scss'],
})
export class SearchResultsComponent implements AfterViewInit {
    readonly xtreamStore = inject(XtreamStore);
    readonly router = inject(Router);
    readonly activatedRoute = inject(ActivatedRoute);
    readonly databaseService = inject(DatabaseService);
    private readonly backNavigation = inject(WorkspaceBackNavigationService);
    // Fetched when a check runs: neither is needed to show the results.
    private readonly injector = inject(Injector);
    private get vodSources(): VodSourceResolverService {
        return this.injector.get(VodSourceResolverService);
    }
    private get translate(): TranslateService {
        return this.injector.get(TranslateService);
    }
    /** « Check tracks » results, per result id. */
    readonly trackChecks = signal<Record<string, TrackCheck>>(
        readStoredTrackChecks(typeof localStorage === 'undefined' ? undefined : localStorage)
    );
    /** The tracks can be read only in the desktop app (ffprobe in the main process). */
    readonly canCheckTracks = !!window.electron?.probeStreamTracks;
    /** « Check all tracks »: how far it has got, null when it is not running. */
    readonly checkAllProgress = signal<{ done: number; total: number } | null>(null);
    private checkAllStopped = false;

    /** The films of the results that « Check all tracks » would check. */
    private checkAllTargets(): XtreamSearchResultItem[] {
        const seen = new Set<string>();
        return this.xtreamStore.searchResults().filter((item) => {
            const key = this.trackKey(item);
            if (!this.tracksCheckable(item) || seen.has(key)) {
                return false;
            }
            seen.add(key);
            const check = this.trackChecks()[key];
            return !(check?.state === 'done' && check.ok);
        });
    }

    /** True when the results hold a film that can still be checked. */
    readonly checkAllAvailable = computed(
        () => this.canCheckTracks && (this.trackChecks(), this.checkAllTargets().length > 0)
    );

    /**
     * Checks every film of the results not checked yet (or whose check
     * failed), ONE AT A TIME: most accounts allow one or two connections,
     * so parallel checks would fail and could stop a stream being watched.
     */
    async checkAllTracks(): Promise<void> {
        if (this.checkAllProgress()) {
            return;
        }
        const targets = this.checkAllTargets();
        this.checkAllStopped = false;
        this.checkAllProgress.set({ done: 0, total: targets.length });
        for (const [index, item] of targets.entries()) {
            if (this.checkAllStopped) {
                break;
            }
            await this.checkTracks(item);
            this.checkAllProgress.set({ done: index + 1, total: targets.length });
        }
        this.checkAllProgress.set(null);
    }

    /** Stops after the film being checked. */
    stopCheckAll(): void {
        this.checkAllStopped = true;
    }
    private readonly logger = createLogger('XtreamSearchResults');
    readonly routeSearchTerm = queryParamSignal(
        this.activatedRoute,
        'q',
        (value) => (value ?? '').trim()
    );

    /** Search term from store */
    readonly searchTerm = this.xtreamStore.searchTerm;

    /** Search filters from store */
    readonly filters = this.xtreamStore.searchFilters;
    private globalSearchRequestVersion = 0;
    private lastGlobalSearchTerm = '';
    private lastGlobalSearchTypes: string[] = [];
    private lastGlobalSearchExcludeHidden?: boolean;
    readonly hasMoreGlobalResults = signal(false);
    readonly isLoadingMoreGlobalResults = signal(false);

    private static readonly GROUP_BY_STORAGE_KEY =
        'global-search-group-by-playlist';
    private static readonly EXCLUDE_HIDDEN_STORAGE_KEY =
        'xtream-search-exclude-hidden';
    private static readonly TYPE_FILTERS_STORAGE_KEY =
        'global-search-type-filters';

    readonly isGlobalSearch =
        this.activatedRoute.snapshot.data?.['isGlobalSearch'] === true;

    /** Nothing of the portal's catalog is loading or importing any more. */
    private readonly isCatalogReady = computed(
        () =>
            !this.xtreamStore.isLoadingContent() &&
            !this.xtreamStore.isLoadingCategories() &&
            !this.xtreamStore.isImporting()
    );

    /** Whether to group global search results by playlist */
    readonly groupByPlaylist = signal(
        localStorage.getItem(SearchResultsComponent.GROUP_BY_STORAGE_KEY) !==
            'false'
    );

    /** Whether to exclude content from hidden categories */
    readonly excludeHidden = signal(
        localStorage.getItem(
            SearchResultsComponent.EXCLUDE_HIDDEN_STORAGE_KEY
        ) === 'true'
    );

    readonly filterConfig = [
        {
            key: 'live' as keyof SearchFilters,
            label: 'Live TV',
            translationKey: 'PORTALS.SIDEBAR.LIVE_TV',
        },
        {
            key: 'movie' as keyof SearchFilters,
            label: 'Movies',
            translationKey: 'PORTALS.SIDEBAR.MOVIES',
        },
        {
            key: 'series' as keyof SearchFilters,
            label: 'Series',
            translationKey: 'PORTALS.SIDEBAR.SERIES',
        },
    ];

    /** Grouped results computed once per result change (avoids recalculating on every CD cycle) */
    readonly groupedResults = computed(() => {
        const results = this.xtreamStore.searchResults();
        if (!this.isGlobalSearch) {
            return [];
        }
        return groupResultsByPlaylistId(results);
    });

    /** Resets to the first chunk whenever a new result set replaces the old. */
    private readonly inPortalVisibleCount = linkedSignal({
        source: () => this.xtreamStore.searchResults(),
        computation: () => IN_PORTAL_RESULTS_CHUNK,
    });

    /** Windowed slice of the in-portal search results. */
    readonly visibleInPortalResults = computed(() =>
        this.xtreamStore.searchResults().slice(0, this.inPortalVisibleCount())
    );

    /**
     * Feeds the search layout's infinite scroll so its auto-fill can reveal
     * further chunks even when the rendered ones do not overflow the viewport.
     */
    readonly hasMoreSearchResults = computed(() =>
        this.isGlobalSearch
            ? this.hasMoreGlobalResults()
            : this.xtreamStore.searchResults().length >
              this.inPortalVisibleCount()
    );

    readonly isAppendingSearchResults = computed(
        () => this.isGlobalSearch && this.isLoadingMoreGlobalResults()
    );

    /**
     * RENDERED result count for the layout's overflow re-measure: the
     * windowed slice for in-portal mode (grows chunk by chunk), the full
     * loaded set for global mode (server pages append into it).
     */
    readonly renderedSearchResultsCount = computed(() =>
        this.isGlobalSearch
            ? this.xtreamStore.searchResults().length
            : this.visibleInPortalResults().length
    );

    /**
     * Result-set identity for the layout's near-end latch and auto-fill
     * budget. Type filters and the hidden-categories toggle replace the
     * result set without changing the term, so they are part of the identity.
     */
    readonly searchResetIdentity = computed(() => {
        const filters = this.filters();
        return [
            this.searchTerm(),
            String(filters.live),
            String(filters.movie),
            String(filters.series),
            String(this.excludeHidden()),
        ].join('|');
    });

    onResultsNearEnd(): void {
        if (this.isGlobalSearch) {
            void this.loadMoreGlobalResults();
            return;
        }

        const total = this.xtreamStore.searchResults().length;
        if (this.inPortalVisibleCount() < total) {
            this.inPortalVisibleCount.update(
                (count) => count + IN_PORTAL_RESULTS_CHUNK
            );
        }
    }

    constructor() {
        if (this.isGlobalSearch) {
            const savedFilters = localStorage.getItem(
                SearchResultsComponent.TYPE_FILTERS_STORAGE_KEY
            );
            if (savedFilters) {
                try {
                    const parsed = JSON.parse(
                        savedFilters
                    ) as Partial<SearchFilters>;
                    this.xtreamStore.setSearchFilters({
                        live: parsed.live !== false,
                        movie: parsed.movie !== false,
                        series: parsed.series !== false,
                    });
                } catch {
                    // Ignore malformed storage value and keep defaults.
                }
            }
        }

        // Created first so a route `q` reaches the store before the search
        // effect's first run: a term left in the store by an earlier visit
        // must not be queried on the way to the route's term.
        effect(() => {
            const queryTerm = this.routeSearchTerm();
            if (queryTerm === untracked(this.searchTerm)) {
                return;
            }

            this.xtreamStore.setSearchTerm(queryTerm);
        });

        // One effect for both triggers, so a term and the end of catalog
        // loading arriving in the same flush run one search, not two.
        // - A new term runs at once: typed terms arrive already debounced by
        //   the workspace shell (SEARCH_INPUT_DEBOUNCE_MS), and a term from
        //   the URL or a filter change is a single deliberate change. A newer
        //   term supersedes an older query still in flight (request versions).
        // - A prefilled in-portal search (a reload or deep link with `q`) can
        //   run while the portal's catalog is still loading, and the in-portal
        //   search reads that catalog: it runs again once loading has finished.
        let previousTerm: string | undefined;
        let wasCatalogReady: boolean | undefined;
        effect(() => {
            const term = this.searchTerm();
            const ready = this.isCatalogReady();
            const termChanged = term !== previousTerm;
            const becameReady =
                wasCatalogReady === false && ready && !this.isGlobalSearch;
            previousTerm = term;
            wasCatalogReady = ready;
            if (!termChanged && !becameReady) {
                return;
            }
            untracked(() => {
                if (term.length >= this.minSearchLength) {
                    this.executeSearch();
                } else if (termChanged) {
                    this.clearResultsOnly();
                }
            });
        });
    }

    ngAfterViewInit() {
        this.xtreamStore.setSelectedContentType('vod');
    }

    executeSearch() {
        const filters = this.filters();
        const types = Object.entries(filters)
            .filter(([, enabled]) => enabled)
            .map(([type]) => type);
        const excludeHidden = this.excludeHidden();

        if (this.isGlobalSearch) {
            this.searchGlobal(this.searchTerm(), types, excludeHidden);
        } else {
            this.xtreamStore.searchContent({
                term: this.searchTerm(),
                types,
                excludeHidden,
            });
        }
    }

    /**
     * Update a single filter in the store
     */
    updateFilter(key: keyof SearchFilters, value: boolean) {
        this.xtreamStore.updateSearchFilter(key, value);

        if (this.isGlobalSearch) {
            localStorage.setItem(
                SearchResultsComponent.TYPE_FILTERS_STORAGE_KEY,
                JSON.stringify(this.xtreamStore.searchFilters())
            );
        }

        if (this.searchTerm().length >= this.minSearchLength) {
            this.executeSearch();
        }
    }

    /**
     * Clear only the results, not the search term/filters
     */
    private clearResultsOnly() {
        this.globalSearchRequestVersion++;
        this.xtreamStore.setIsSearching(false);
        this.hasMoreGlobalResults.set(false);
        this.isLoadingMoreGlobalResults.set(false);
        this.lastGlobalSearchTerm = '';
        this.lastGlobalSearchTypes = [];
        this.lastGlobalSearchExcludeHidden = undefined;
        this.xtreamStore.setGlobalSearchResults([]);
    }

    async searchGlobal(
        term: string,
        types: string[],
        excludeHidden?: boolean,
        append = false
    ) {
        const trimmedTerm =
            term.trim() || (append ? this.lastGlobalSearchTerm : '');
        const effectiveTypes =
            append && this.lastGlobalSearchTypes.length > 0
                ? this.lastGlobalSearchTypes
                : types;
        const effectiveExcludeHidden =
            append && this.lastGlobalSearchExcludeHidden !== undefined
                ? this.lastGlobalSearchExcludeHidden
                : excludeHidden;

        if (
            trimmedTerm.length < this.minSearchLength ||
            effectiveTypes.length === 0
        ) {
            this.clearResultsOnly();
            return;
        }

        if (
            append &&
            (!this.hasMoreGlobalResults() ||
                this.isLoadingMoreGlobalResults() ||
                this.xtreamStore.isSearching() ||
                // An append continues the LAST EXECUTED search. While an
                // edited query is still debouncing, the visible results
                // belong to the old term — fetching a new-term page at the
                // old offset would interleave two different queries.
                trimmedTerm !== this.lastGlobalSearchTerm)
        ) {
            return;
        }

        const requestVersion = ++this.globalSearchRequestVersion;
        const offset = append ? this.getCurrentGlobalSearchResults().length : 0;

        if (append) {
            this.isLoadingMoreGlobalResults.set(true);
        } else {
            this.lastGlobalSearchTerm = trimmedTerm;
            this.lastGlobalSearchTypes = [...effectiveTypes];
            this.lastGlobalSearchExcludeHidden = effectiveExcludeHidden;
            this.hasMoreGlobalResults.set(false);
            this.isLoadingMoreGlobalResults.set(false);
            this.xtreamStore.setIsSearching(true);
        }

        try {
            const results = await this.databaseService.globalSearchContent(
                trimmedTerm,
                effectiveTypes,
                effectiveExcludeHidden,
                undefined,
                {
                    limit: GLOBAL_SEARCH_PAGE_SIZE + 1,
                    offset,
                }
            );

            if (requestVersion !== this.globalSearchRequestVersion) {
                return;
            }

            if (results && Array.isArray(results)) {
                const visibleResults = results.slice(
                    0,
                    GLOBAL_SEARCH_PAGE_SIZE
                );
                this.hasMoreGlobalResults.set(
                    results.length > GLOBAL_SEARCH_PAGE_SIZE
                );
                this.xtreamStore.setGlobalSearchResults(
                    append
                        ? [
                              ...this.getCurrentGlobalSearchResults(),
                              ...visibleResults,
                          ]
                        : visibleResults
                );
            } else {
                this.xtreamStore.setIsSearching(false);
                this.hasMoreGlobalResults.set(false);
            }
        } catch (error) {
            if (requestVersion !== this.globalSearchRequestVersion) {
                return;
            }

            this.logger.error('Error in global search', error);
            if (append) {
                this.hasMoreGlobalResults.set(false);
            } else {
                this.xtreamStore.setSearchError();
            }
        } finally {
            if (requestVersion === this.globalSearchRequestVersion) {
                this.isLoadingMoreGlobalResults.set(false);
                if (!append) {
                    this.xtreamStore.setIsSearching(false);
                }
            }
        }
    }

    async loadMoreGlobalResults(): Promise<void> {
        if (!this.isGlobalSearch) {
            return;
        }

        const filters = this.filters();
        const types = Object.entries(filters)
            .filter(([, enabled]) => enabled)
            .map(([type]) => type);

        await this.searchGlobal(
            this.searchTerm(),
            types,
            this.excludeHidden(),
            true
        );
    }

    selectItem(item: XtreamSearchResultItem) {
        if (isM3uGlobalSearchResult(item as GlobalSearchResult)) {
            this.selectM3uItem(item as GlobalSearchResult);
            return;
        }

        const playlistId = item.playlist_id ?? this.xtreamStore.playlistId();
        if (!playlistId) {
            return;
        }

        const type = (item.type === 'movie' ? 'vod' : item.type) as ContentType;
        const navigationType =
            item.type === 'movie'
                ? 'movie'
                : item.type === 'series'
                  ? 'series'
                  : 'live';
        this.xtreamStore.setSelectedContentType(type);

        const navigation = buildXtreamNavigationTarget({
            playlistId,
            type: navigationType,
            categoryId: item.category_id,
            itemId: item.xtream_id,
            title: item.title,
            imageUrl: item.poster_url,
        });

        void this.router.navigate(navigation.link, {
            state: navigation.state,
        });
    }

    /** History Back; the portal's default section when it opened the session. */
    goBack(): void {
        this.backNavigation.back(() =>
            workspacePortalCommands(this.activatedRoute, 'xtreams')
        );
    }

    toggleGroupByPlaylist(value: boolean) {
        this.groupByPlaylist.set(value);
        localStorage.setItem(
            SearchResultsComponent.GROUP_BY_STORAGE_KEY,
            String(value)
        );
    }

    toggleExcludeHidden(value: boolean) {
        this.excludeHidden.set(value);
        localStorage.setItem(
            SearchResultsComponent.EXCLUDE_HIDDEN_STORAGE_KEY,
            String(value)
        );
        if (this.searchTerm().length >= this.minSearchLength) {
            this.executeSearch();
        }
    }

    getGroupedResults() {
        return this.groupedResults();
    }

    /**
     * The in-portal search is a nested view (reached from the toolbar
     * search box or an actor page), so it offers the header's Back; the
     * global search is a top-level sidebar destination.
     */
    get backAvailable(): boolean {
        return !this.isGlobalSearch;
    }

    get minSearchLength(): number {
        return this.isGlobalSearch ? 2 : 3;
    }

    get initialDescriptionKey(): string {
        return this.isGlobalSearch
            ? 'PORTALS.SEARCH_VIEW.GLOBAL_INITIAL_DESCRIPTION'
            : 'PORTALS.SEARCH_VIEW.INITIAL_DESCRIPTION';
    }

    getDisplayType(item: XtreamSearchResultItem): string {
        const result = item as GlobalSearchResult;
        if (isM3uGlobalSearchResult(result) && result.radio === 'true') {
            return 'radio';
        }

        return item.type;
    }

    /** A film of an Xtream playlist: its file can be checked. */
    tracksCheckable(item: XtreamSearchResultItem): boolean {
        return (
            this.canCheckTracks &&
            item.type === 'movie' &&
            !isM3uGlobalSearchResult(item as GlobalSearchResult) &&
            !!(item.playlist_id ?? this.xtreamStore.playlistId())
        );
    }

    trackKey(item: XtreamSearchResultItem): string {
        return `${item.playlist_id ?? this.xtreamStore.playlistId()}:${item.xtream_id}`;
    }

    /** The card's action: « Check tracks », « Checking… », or none once checked. */
    trackActionLabel(item: XtreamSearchResultItem): string {
        if (!this.tracksCheckable(item)) {
            return '';
        }
        const check = this.trackChecks()[this.trackKey(item)];
        if (!check) {
            return this.translate.instant('PORTALS.SEARCH_VIEW.CHECK_TRACKS');
        }
        return this.translate.instant(
            check.state === 'checking'
                ? 'PORTALS.SEARCH_VIEW.CHECKING_TRACKS'
                : 'PORTALS.SEARCH_VIEW.CHECK_TRACKS_AGAIN'
        );
    }

    /** The line under the title: the category, then what the check found. */
    resultLabel(item: XtreamSearchResultItem): string {
        const check = this.trackChecks()[this.trackKey(item)];
        const category = this.categoryOf(item);
        if (check?.state !== 'done') {
            return category;
        }
        const label = check.ok
            ? this.tracksLabel(check.result)
            : this.translate.instant(check.reason);
        return category ? `${category} · ${label}` : label;
    }

    /**
     * Reads the start of the film's file (ffprobe in the main process) and
     * shows its audio and subtitle languages — the provider does not say
     * them, and a category name can be wrong.
     */
    async checkTracks(item: XtreamSearchResultItem): Promise<void> {
        const key = this.trackKey(item);
        const playlistId = item.playlist_id ?? this.xtreamStore.playlistId();
        if (!this.tracksCheckable(item) || !playlistId || this.trackChecks()[key]?.state === 'checking') {
            return;
        }
        const set = (check: TrackCheck) => this.trackChecks.update((all) => ({ ...all, [key]: check }));
        const failed = (reason = 'PORTALS.SEARCH_VIEW.TRACKS_FAILED') =>
            set({ state: 'done', ok: false, reason });
        set({ state: 'checking' });
        try {
            const resolved = await this.vodSources.resolve({
                id: `${playlistId}:xtream:${item.xtream_id}`,
                playlistId: String(playlistId),
                playlistName: String(item.playlist_name ?? ''),
                portalType: 'xtream',
                contentId: Number(item.xtream_id),
                rawTitle: item.title,
                matchConfidence: 'exact',
                posterUrl: item.poster_url ?? null,
            });
            const playback = resolved?.playback;
            if (!playback?.streamUrl) {
                failed();
                return;
            }
            const result = await window.electron.probeStreamTracks!(playback.streamUrl, {
                userAgent: playback.userAgent ?? null,
                referer: playback.referer ?? null,
                origin: playback.origin ?? null,
            });
            if (!result.ok) {
                failed(
                    result.error === 'ffprobe-missing'
                        ? 'PORTALS.SEARCH_VIEW.TRACKS_NO_FFPROBE'
                        : 'PORTALS.SEARCH_VIEW.TRACKS_FAILED'
                );
                return;
            }
            const tracks = { audio: result.audio, subtitles: result.subtitles };
            set({ state: 'done', ok: true, result: tracks });
            storeTrackCheck(typeof localStorage === 'undefined' ? undefined : localStorage, key, tracks);
        } catch (error) {
            this.logger.warn('Reading the tracks failed:', error);
            failed();
        }
    }

    /** « Audio: Portuguese · Subtitles: English, French ». */
    tracksLabel(result: Pick<StreamTracksResult, 'audio' | 'subtitles'>): string {
        const tr = (key: string, params?: object) => this.translate.instant(key, params);
        const locale = this.translate.currentLang || 'en';
        const none = tr('PORTALS.SEARCH_VIEW.TRACKS_NONE');
        const name = (code: string | null) =>
            code ? trackLanguageName(code, locale) : tr('PORTALS.SEARCH_VIEW.TRACKS_UNLABELLED');
        const unique = (names: string[]) => [...new Set(names)].join(', ');
        const audio = result.audio.length ? unique(result.audio.map((a) => name(a.language))) : none;
        const picture = tr('PORTALS.SEARCH_VIEW.TRACKS_PICTURE');
        const subtitles = result.subtitles.length
            ? unique(result.subtitles.map((s) => name(s.language) + (s.text ? '' : ` (${picture})`)))
            : none;
        return `${tr('PORTALS.SEARCH_VIEW.TRACKS_AUDIO', { languages: audio })} · ${tr('PORTALS.SEARCH_VIEW.TRACKS_SUBTITLES', { languages: subtitles })}`;
    }

    /**
     * The category a result is listed in (« Movies Germany »), shown under
     * its title so the same film found in several categories can be told
     * apart without opening each one. An M3U channel shows its group.
     */
    categoryOf(item: XtreamSearchResultItem): string {
        const named = (item as { category_name?: string | null }).category_name;
        if (named) {
            return named;
        }
        const result = item as GlobalSearchResult;
        return isM3uGlobalSearchResult(result) ? result.group_title || '' : '';
    }

    private getCurrentGlobalSearchResults(): GlobalSearchResult[] {
        return this.xtreamStore.searchResults() as GlobalSearchResult[];
    }

    private selectM3uItem(item: GlobalSearchResult): void {
        if (!isM3uGlobalSearchResult(item)) {
            return;
        }

        void this.router.navigate(
            ['/workspace', 'playlists', item.playlist_id, 'all'],
            {
                state: {
                    openM3uChannelUrl: item.stream_url,
                },
            }
        );
    }
}
