/*
 * Photos for Proton
 * Copyright (C) 2026 Akoos <https://akoos.eu>
 *
 * Source:  https://github.com/gitakoos/photos-desktop
 * Website: https://www.photosforproton.eu
 *
 * This file is part of Photos for Proton.
 *
 * Photos for Proton is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License version 3 as
 * published by the Free Software Foundation.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE. See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program. If not, see <https://www.gnu.org/licenses/>.
 */

import {
  useCallback,
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type WheelEvent,
} from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { rpc } from "../lib/rpc";
import { useFollowOpenPhoto } from "../lib/viewerFollow";
import { refreshSharedBackup } from "../lib/backupRefresh";
import { PlaceRetries } from "../lib/placeRetries";
import { timelineReadOnReturn } from "../lib/timelineRefresh";
import { formatBytes, locale } from "../lib/format";
import { downloadMessage, downloadPhotos, type SaveProgress } from "../lib/download";
import { pinOffline, unpinOffline, watchOffline } from "../lib/offline";
import { DownloadProgress } from "../components/DownloadProgress";
import { useZipSave } from "../components/ZipSave";
import { Avatar } from "../components/Avatar";
import { ProfileMenu, type Account } from "../components/ProfileMenu";
import { Sidebar, type Activity, type SidebarEntry, type SidebarSection } from "../components/Sidebar";
import { WHATS_NEW_ID, WhatsNew } from "../components/WhatsNew";
import { describeMount, useMountActivity, type SyncInfo } from "../lib/mountActivity";
import { SearchField, TopStrip, type SearchPill, type SearchSuggestion } from "../components/TopStrip";
import { foldPhrase, termAtEnd, termsStartedAtEnd, wordForms, type SearchTerm } from "../lib/searchTerms";
import { Settings, DEFAULT_SETTINGS, type AppSettings, type Category as SettingsCategory } from "./Settings";
import { applyTheme } from "../lib/theme";
import { setSeasonalLogo } from "../lib/seasonalLogo";
import { Albums, type Album } from "./Albums";
import {
  readAlbumLayout,
  readAlbumOrder,
  readAlbumSort,
  readPhotoOrders,
  type AlbumPhotoOrder,
  type AlbumSort,
} from "../lib/albumView";
import { CalendarLayoutSwitch, CalendarView, type CalendarMonth } from "../components/CalendarView";
import { readCalendarLayout } from "../lib/calendarScroll";
import { monthYearLabel } from "../lib/scrollPills";
import { albumAddMessage } from "../lib/albumAdd";
import { shownAlbums } from "../lib/albumSearch";
import { Shared, type Invitation, type SharedItem, type Tab } from "./Shared";
import { Trash } from "./Trash";
import { Duplicates } from "./Duplicates";
import { FixDates } from "./FixDates";
import { Hidden, type HiddenAccess } from "./Hidden";
import { useHidden } from "../hooks/useHidden";
import { MyFiles, type MyFilesFocus } from "./MyFiles";
import { Computers } from "./Computers";
import { myFilesApi } from "../lib/myFilesApi";
import { readTrashPrefs } from "../lib/trashView";
import { myFilesOffered, OFFLINE_FOLDER, SHARED_BY_ME, searchGoesOn, stripUploadTarget, type MyFilesHit, type MyFilesPlace, type MyFilesUploadInto } from "../lib/myFiles";
import { useAlbumOrder } from "../hooks/useAlbumOrder";
import {
  CallMadeIcon,
  CallMergeIcon,
  CalendarViewIcon,
  CallReceivedIcon,
  CheckIcon,
  ChevronLeftIcon,
  CloseIcon,
  CollectionsIcon,
  ComputerIcon,
  ContentCopyIcon,
  DownloadIcon,
  ZipIcon,
  FaceIcon,
  FolderOpenIcon,
  UploadArrowIcon,
  FileIcon,
  FilterIcon,
  FolderIcon,
  HeartIcon,
  LabelIcon,
  ListIcon,
  SlideshowIcon,
  LibraryAddIcon,
  LockIcon,
  MapIcon,
  MoreHorizIcon,
  NavAlbumsIcon,
  NavPhotosIcon,
  NavSharedIcon,
  NavTrashIcon,
  OfflinePinIcon,
  OpenInNewIcon,
  RefreshIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  ShareIcon,
  SwapHorizIcon,
  TrashIcon,
  VisibilityIcon,
  VisibilityOffIcon,
  PrivacyTipIcon,
} from "../components/icons";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CalendarIcon,
  PlaceIcon,
  CompressIcon,
  CollageIcon,
  GifIcon,
  ChevronDownIcon,
  DeleteForeverIcon,
  DragHandleIcon,
  SpinnerIcon,
  ImageIcon,
  MotionPhotoIcon,
  PanoramaIcon,
  PlayArrowIcon,
  RawIcon,
  SortIcon,
  TextIcon,
} from "../components/icons";
import { applyDate, dateLabel, inDate, type DateQuery } from "../lib/dateQuery";
import { datePhrases } from "../lib/relativeDates";
import { weekStart } from "../lib/calendarDays";
import { en } from "../lib/locales/en";
import { pickForUpload, Upload } from "../components/Upload";
import {
  CollectionPage,
  EntryGrid,
  LibraryPage,
  LibraryTiles,
  LocalPeoplePage,
  type CollectionSection,
  type DriveCollection,
  type DriveCollections,
  type LibraryEntry,
  type LibraryPageKind,
  type Tile,
} from "../components/Library";
import { MapView, type MapPoint } from "../components/MapView";
import { ImportReview } from "../components/ImportReview";
import { AlbumAddPhotos, type PickerSearch } from "../components/AlbumAddPhotos";
import { LabelPicker } from "../components/LabelPicker";
import { PhotoLabels } from "../components/PhotoLabels";
import { useLocalLabels } from "../hooks/useLocalLabels";
import { useLabelKeywords, useLabelSearch } from "../hooks/useLabelSearch";
import { useNamePills } from "../hooks/useNamePills";
import { useLeaving } from "../hooks/useLeaving";
import { NO_LABELS, labelIndex, labelUsage, matchesLabels, pruneLabels, type LabelFilter } from "../lib/labelFilter";
import { labelKey } from "../lib/labels";
import {
  FIELD,
  alternatives,
  dateAtEnd,
  describedText,
  foldText,
  isExact,
  matchesAlternatives,
  matchesNamePills,
  metaText,
  monthNames,
  nameOfMetaText,
  pillText,
  quotedPhrases,
  restAfterPill,
  resultsTitle,
  stripped,
  withoutNameTerms,
} from "../lib/searchQuery";
import { indexNames, unsettledUids, type IndexedName } from "../lib/nameIndex";
import { coalesced } from "../lib/coalesced";
import { Lightbox } from "../components/Lightbox";
import { Confirm } from "../components/Confirm";
import { ContextMenu, type MenuAction, type MenuAt } from "../components/ContextMenu";
import { photoMenu as photoMenuRows } from "../lib/photoMenu";
import { offeredFor, photoRowsFor } from "../lib/hiddenActions";
import { narrowByFilter, orderTimeline } from "../lib/timelineView";
import { contextTarget, fromKeyboard, keyboardTarget, menuPoint } from "../lib/contextTarget";
import { menuOf } from "../lib/menuGroups";
import { backgroundMenuItems, type BackgroundItem } from "../lib/backgroundMenu";
import { startView } from "../lib/startPage";
import { AlbumPicker, AlbumPhotoLossDialog, NameDialog } from "../components/AlbumDialogs";
import { ShareDialog } from "../components/ShareDialog";
import { FILTER_LEAVE_MS, FilterPanel, type FilterPage, type MediaType } from "../components/FilterPanel";
import { PhotoGrid, PhotoGridSkeleton } from "../components/PhotoGrid";
import { VirtualSections } from "../components/VirtualSections";
import {
  cachedThumbnail,
  connectThumbServer,
  disconnectThumbServer,
  previewsKept,
  thumbUrl,
} from "../lib/thumbStore";
import { useThumbnails } from "../hooks/useThumbnails";
import { DebugHud } from "../components/DebugHud";
import { Marquee, SelectionBar, useSelection } from "../hooks/useSelection";
import { useLocalFaces } from "../hooks/useLocalFaces";
import { usePhotoText } from "../hooks/usePhotoText";
import { useComputerSyncNotice } from "../hooks/useComputerSync";
import { driveReadKinds, migrateSettings, peopleOnOffer, searchFromCopiesOnly, searchOnOffer } from "../lib/driveModel";
import { driveBackupPromptItems, driveBackupPromptPossible, type DriveBackupItem } from "../lib/driveBackupPrompt";
import { inTimelineOrder, isScanSpeed, nameableInTimeline, scanBusy, statusLine, type PersonView } from "../lib/localFaces";
import { PersonActions, PersonPicker } from "../components/PersonActions";
import { PersonFindPanel } from "../components/PersonFindPanel";
import { DateEditPanel } from "../components/DateEditPanel";
import { PlaceEditPanel } from "../components/PlaceEditPanel";
import { MetaEditPanel, type MetaKind } from "../components/MetaEditPanel";
import { GifMaker } from "../components/GifMaker";
import { Collage } from "../components/Collage";
import { collageSelection } from "../lib/collageLayout";
import { photoSpanLabel } from "../lib/albumSpan";
import type { DateEditMode, DateEditStatus } from "../lib/dateEdit";
import type { CompressStatus } from "../lib/compression";
import { PhotoFaces } from "../components/PhotoFaces";
import { useWarmViews } from "../hooks/useWarmViews";
import { CATEGORIES, isVideo, TAG, withFavorite } from "../lib/tags";
import { cachedMediaType } from "../lib/mediaTypes";
import { useUploads } from "../hooks/useUploads";
import { LANGS, useLang, useT, useTn } from "../lib/i18n";
import { applyValues, changedValues, chosenValues, type AppliedValue } from "../lib/settingsSyncMap";
import { isWindows } from "../lib/platform";
import { onThisDay, seasons } from "../lib/memories";
import { matchTheme, pillsByItself, themeEntries, themeNameKey, themePhotos, THEME_ROW_LIMIT, type ThemesReply } from "../lib/themes";
import { dropPreview, prefetchAfter } from "../lib/previewStore";
import { unwarmedBatches, warmWholeBatch } from "../lib/warmBatches";
import { forgetNames } from "../lib/photoNames";
import { useAppToast } from "../lib/appToast";
import "../styles/Photos.css";

/** Each category's mark in the filter menu, where there is one to draw. */
const CATEGORY_ICONS: Record<string, ReactNode> = {
  fav: <HeartIcon size={17} />,
  video: <PlayArrowIcon size={17} />,
  live: <MotionPhotoIcon size={17} />,
  selfie: <FaceIcon size={17} />,
  pano: <PanoramaIcon size={17} />,
  raw: <RawIcon size={17} />,
};

/** How many neighbours on each side of the open photo to warm in advance. */
const PREFETCH_RADIUS = 2;

type TimelineItem = { uid: string; captureTime: number; tags: number[] };

/** Photos asked about per call while the map gathers places. */
const PLACES_BATCH = 2000;
type NodeMeta = { name: string; mediaType: string | null };
const NO_ENTRIES: LibraryEntry[] = [];
/** What an action works on: the standing selection, or items a menu was opened on outside it. */
type Acting = string[] | "selection";
type View = "photos" | "albums" | "shared" | "trash" | "myfiles" | "computers";
/** The most names one My files search lists, and the most photos the search beside it lists. */
const MY_FILES_HITS = 50;
const PHOTO_HITS = 8;

/**
 * What to tell the viewer a photo is, and only when it is actually known.
 *
 * `undefined` is the honest answer for a photo nothing has resolved yet, and it matters:
 * the viewer reads the media type out of the details it fetches anyway, but only for a
 * caller that did not already claim to know. A confident "image" on a video is worse
 * than saying nothing, because it silences that fallback.
 */
function videoKind(item: TimelineItem): "video" | "image" | undefined {
  const known = isVideo(item.tags, cachedMediaType(item.uid));
  if (known === undefined) return undefined;
  return known ? "video" : "image";
}

// Desktop is wide, so use a size-based grid: cells stay small, many per row.
// Zoom changes the minimum cell width (in px). The chosen step is persisted in
// the settings, so the default only applies before a first choice is made.
const CELL_SIZES = [92, 116, 148, 190, 248];
/** The wheel travel one zoom step takes (a mouse notch is 100), and the least time between steps. */
const WHEEL_STEP = 60;
/** How long the typing pauses before a typed date becomes a pill: Android's 700 ms. */
const DATE_PILL_MS = 700;
/** How often the phone's copies on Drive are looked at again, and how stale they may be when
 *  the window comes back before they are. */
/** What the settings sync checks a value against: the defaults a reset goes back to, and the languages here. */
const SYNC_CTX = { defaults: DEFAULT_SETTINGS, langs: LANGS.map((l) => l.value) };
/** How often the window asks the sidecar for settings it took in from Drive. */
const SETTINGS_PULL_MS = 30 * 1000;

/**
 * Set when the saved settings could not be read (the keystore refused its key). The page then
 * runs on defaults, and saving those over the real settings would lose them, the app lock
 * included, so nothing is saved for the rest of the session.
 */
let settingsUnreadable = false;

/** Keeps the settings, unless they could not be read this session. */
function saveSettings(settings: AppSettings): Promise<unknown> {
  if (settingsUnreadable) return Promise.resolve();
  return invoke("store_set", { name: "settings", value: JSON.stringify(settings) });
}
const DRIVE_REFRESH_MS = 15 * 60 * 1000;
const DRIVE_REFRESH_ON_FOCUS_MS = 5 * 60 * 1000;
/** A search by what a photo shows waits for this much typed, and for the typing to settle. */
const SEMANTIC_MIN_CHARS = 3;
const SEMANTIC_SETTLE_MS = 350;
/** How often the search text model is asked for again while a metered connection holds it back. */
const TEXT_MODEL_RETRY_MS = 60 * 1000;
/** How often the themes are asked again while the classification is still catching up. */
const THEMES_POLL_MS = 2500;
const WHEEL_STEP_MS = 140;

// The album LIST's own zoom ladder (minimum card width in px). The first step is the
// current size, so zooming only ever makes the cards larger, down to a few per row.
const ALBUM_SIZES = [190, 230, 280, 340, 420];

// The album-sort menu's options, in display order, with their label keys.
const ALBUM_SORTS: { key: AlbumSort; labelKey: string }[] = [
  { key: "activity", labelKey: "albums.sortActivity" },
  { key: "name", labelKey: "albums.sortName" },
  { key: "newest", labelKey: "albums.sortNewest" },
  { key: "count", labelKey: "albums.sortCount" },
  { key: "custom", labelKey: "albums.sortCustom" },
];

function monthKey(ts: number): string {
  const d = new Date(ts);
  return `${d.getFullYear()}-${d.getMonth()}`;
}

/** The open album's date for the masthead, in the reader's locale. Proton times can
 *  arrive in seconds or milliseconds, so normalise before formatting. */
function albumDateLabel(time: number): string {
  const ms = time < 1e11 ? time * 1000 : time;
  return new Date(ms).toLocaleDateString(locale, {
    year: "numeric",
    month: "long",
    day: "numeric",
  });
}

/**
 * An open album's masthead: cover, title, a line of facts and the album's actions. One
 * for the reader's own albums and those shared with or by them, so a shared album opens
 * looking like any other. The shell drives its collapse through `heroRef`.
 */
function AlbumHero({
  heroRef,
  cover,
  title,
  sub,
  accent = false,
  children,
}: {
  heroRef: RefObject<HTMLElement | null>;
  cover: string | null | undefined;
  title: string;
  sub: string;
  /** The title in the accent colour, as a mode such as arranging shows it. */
  accent?: boolean;
  children: ReactNode;
}) {
  return (
    <header className="g-albumhero" ref={heroRef}>
      <div className="g-albumhero-cover">
        {cover ? <img src={cover} alt="" draggable={false} /> : <div className="g-cell-ph" />}
      </div>
      <div className="g-albumhero-meta">
        <h1 className="g-albumhero-title" style={accent ? { color: "var(--accent)" } : undefined}>
          {title}
        </h1>
        <div className="g-albumhero-sub">{sub}</div>
        {/* The album's actions, at the masthead's bottom-right like the web. */}
        <div className="g-albumhero-actions">{children}</div>
      </div>
    </header>
  );
}

/** The most timeline items one page carries, and the wait before asking again when none had arrived. */
const TIMELINE_PAGE = 20_000;
const TIMELINE_POLL_MS = 250;

export function Photos({
  email,
  offline = false,
  onSignOut,
}: {
  email: string;
  /** Open on the photos kept offline while Proton cannot be reached. */
  offline?: boolean;
  onSignOut: () => void;
}) {
  const t = useT();
  const tn = useTn();
  const [allItems, setItems] = useState<TimelineItem[]>([]);
  // What is hidden stays out of every list below; only the Hidden page reads `allItems`.
  const hidden = useHidden(true);
  const items = useMemo(
    () => (hidden.photoCount + hidden.albumCount > 0 ? allItems.filter((it) => !hidden.isPhoto(it.uid)) : allItems),
    [allItems, hidden],
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  // Timeline content filter (view state, not persisted): multi-select categories
  // combined OR, a single media type, and the picked labels (any of them, or all). All of
  // them drive the grid in real time; the search shows the labels as its pills.
  const [categories, setCategories] = useState<Set<string>>(new Set());
  const [mediaType, setMediaType] = useState<MediaType>("all");
  const [labelFilter, setLabelFilter] = useState<LabelFilter>(NO_LABELS);
  const [filterOpen, setFilterOpen] = useState(false);
  const [filterPage, setFilterPage] = useState<FilterPage>("filters");
  // Where the panel hangs from in the sidebar layout: under the filter button at the right.
  const [filterAnchor, setFilterAnchor] = useState<{ x: number; y: number } | undefined>(undefined);
  // The timeline's order, from the toolbar's sort menu: by when a photo was taken (in
  // months) or by its name (one grid), newest or A first unless turned round.
  const [timelineSort, setTimelineSort] = useState<{ by: "taken" | "name"; asc: boolean }>({
    by: "taken",
    asc: false,
  });
  // The toolbar menu dropped from its button: the sort, or the albums' sort.
  const [toolMenu, setToolMenu] = useState<{ kind: "sort" | "albumSort"; x: number; y: number } | null>(null);
  const [view, setView] = useState<View>("photos");
  // Lifted so the open album's header can share the top bar row.
  const [albumOpen, setAlbumOpen] = useState<Album | null>(null);
  // Lifted so the Shared by-me / with-me toggle can live in the top bar row too.
  const [sharedTab, setSharedTab] = useState<Tab>("by");
  const [sharedCount, setSharedCount] = useState<number | null>(null);
  // Invitations to someone else's photos waiting for an answer: a dot on the Shared tile, and
  // a list over what is shared with the reader. Read again whenever Albums or Shared is shown.
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  // The album list's own search query (transient) and sort order, plus where the sort menu opens.
  const [albumQuery, setAlbumQuery] = useState("");
  const [albumArranging, setAlbumArranging] = useState(false);
  const [albumSortAt, setAlbumSortAt] = useState<{ x: number; y: number } | null>(null);
  // A shared album looked into, lifted for the same reason as the one above: the
  // header its back button lives in belongs to this row.
  const [sharedAlbumOpen, setSharedAlbumOpen] = useState<SharedItem | null>(null);
  // The people or the labels the phone saved to Drive, opened from the Albums tab's tiles.
  const [libraryPage, setLibraryPage] = useState<LibraryPageKind | null>(null);
  // The Calendar's month, kept while one of its days is looked at; null is the newest month with photos.
  const [calendarMonth, setCalendarMonth] = useState<CalendarMonth | null>(null);
  // One of the Collection's sections opened in full. Kept while its photos are looked at, so
  // the way back from them returns to it.
  const [collectionSection, setCollectionSection] = useState<"onthisday" | "seasons" | "themes" | null>(null);
  // The timeline narrowed to one person, one label or the offline set, and where it was
  // opened from, which its back button returns to.
  const [uidFilter, setUidFilter] = useState<{
    name: string;
    uids: Set<string>;
    back: LibraryPageKind | "albums";
    /** A person found on this computer, whose name and photos the page can change. */
    personId?: string;
    /** The Offline page, which also shows the photos of albums kept offline. */
    offline?: boolean;
    /** The Favorites page: whatever carries the heart now, so un-favouriting takes it off. */
    favorites?: boolean;
  } | null>(null);
  // The photos that carry a place, read in batches the first time the map is opened.
  const [places, setPlaces] = useState<{
    points: MapPoint[];
    done: number;
    total: number;
    finished: boolean;
    /** Places are being read from Drive in this round, not only from this computer's cache. */
    reading: boolean;
  } | null>(
    null,
  );
  // Those Drive copies, read when the Albums tab is first shown and again on request.
  const [drive, setDrive] = useState<{
    state: "loading" | "failed" | "ready";
    data: DriveCollections | null;
    at: number;
  } | null>(
    null,
  );
  // A view's own tab or sidebar row takes it back to where it starts: from inside an
  // album to the albums, from inside a shared album to everything shared.
  // Settings and Upload are pages over the current view; opening one closes the other.
  const openSettings = (page?: SettingsCategory) => {
    setUploadOpen(false);
    setSettingsPage(page);
    setSettingsOpen(true);
  };
  /** The My files folder the open Upload page uploads into; null for Photos. */
  const [uploadInto, setUploadInto] = useState<MyFilesUploadInto | null>(null);
  const openUpload = (into: MyFilesUploadInto | null = null) => {
    setSettingsOpen(false);
    setUploadInto(into);
    setUploadOpen(true);
  };
  const myFilesUpload = useRef<MyFilesUploadInto | null>(null);
  const claimMyFilesUpload = useCallback((to: MyFilesUploadInto | null) => {
    myFilesUpload.current = to;
  }, []);
  const stripUpload = () => openUpload(stripUploadTarget(view, !!myFilesUpload.current) === "myFiles" ? myFilesUpload.current : null);
  const goToView = (next: View) => {
    // The strip's search reads as My files' own search on that page, so it starts empty either way.
    if ((next === "myfiles") !== (view === "myfiles")) setQuery("");
    setUploadOpen(false);
    setSettingsOpen(false);
    setLibraryPage(null);
    setUidFilter(null);
    if (next === "albums") setAlbumOpen(null);
    if (next === "shared") setSharedAlbumOpen(null);
    setView(next);
  };
  // Hidden, as on the phone: open only after Windows Hello, and locked again on leaving it or
  // when the window goes away, which also closes whatever was opened from it.
  const [hiddenAccess, setHiddenAccess] = useState<HiddenAccess>("locked");
  const inHidden =
    libraryPage === "hidden" || uidFilter?.back === "hidden" || (!!albumOpen && hidden.isAlbum(albumOpen.uid));
  useEffect(() => {
    if (!inHidden) setHiddenAccess("locked");
  }, [inHidden]);
  useEffect(() => {
    let live = true;
    let off: (() => void) | null = null;
    void listen("window-hidden", () => setHiddenAccess("locked")).then((unlisten) => {
      if (live) off = unlisten;
      else unlisten();
    });
    return () => {
      live = false;
      off?.();
    };
  }, []);
  useEffect(() => {
    if (hiddenAccess !== "locked" || !inHidden || libraryPage === "hidden") return;
    setLightboxIdx(null);
    setUidFilter(null);
    setAlbumOpen(null);
    setView("albums");
    setLibraryPage("hidden");
  }, [hiddenAccess, inHidden, libraryPage]);
  const [confirmHide, setConfirmHide] = useState<string[] | null>(null);
  const [confirmHideAlbum, setConfirmHideAlbum] = useState<Album | null>(null);
  /** Moves photos into Hidden or out of it, and says so. */
  async function hidePhotos(uids: string[], hide: boolean) {
    try {
      await hidden.set("photos", uids, hide);
      setToast(
        hide ? tn("hidden.hiddenToast", uids.length) : t("hidden.shownToast"),
      );
    } catch (e) {
      setToast(String(e));
    }
  }
  async function hideAlbum(album: Album, hide: boolean) {
    try {
      await hidden.set("albums", [album.uid], hide);
      if (hide && albumOpen?.uid === album.uid) setAlbumOpen(null);
      setToast(t(hide ? "hidden.albumHiddenToast" : "hidden.albumShownToast"));
    } catch (e) {
      setToast(String(e));
    }
  }

  /** The timeline narrowed to a set of photos, with a way back to where they were picked. */
  const openFiltered = (filter: {
    name: string;
    uids: Set<string>;
    back: LibraryPageKind | "albums";
    personId?: string;
    offline?: boolean;
    favorites?: boolean;
  }) => {
    goToView("photos");
    setUidFilter(filter);
  };
  const loadInvitations = useCallback(() => {
    rpc<Invitation[]>("listInvitations").then(setInvitations, () => {});
  }, []);
  useEffect(() => {
    if (view === "albums" || view === "shared") loadInvitations();
  }, [view, loadInvitations]);
  // Lifted so the trash's count and its empty button can share the top bar row.
  const [trashCount, setTrashCount] = useState<number | null>(null);
  /** How many of them the trash's filter shows; null while it loads. */
  const [trashShown, setTrashShown] = useState<number | null>(null);
  /** What the Trash view lists: Empty trash destroys these and nothing trashed since. */
  const trashListed = useRef<string[]>([]);
  const onTrashListed = useCallback((uids: string[] | null, shown: number) => {
    trashListed.current = uids ?? [];
    setTrashCount(uids ? uids.length : null);
    setTrashShown(uids ? shown : null);
  }, []);
  /** What the emptying under way is destroying, then what it destroyed and how many it could not. */
  const emptyingListed = useRef<string[]>([]);
  const emptied = useRef<{ gone: string[]; failed: number }>({ gone: [], failed: 0 });
  /**
   * Emptying the trash: "asking" while the request runs, then "server" while Proton is still
   * deleting in the background and the trash is read again until what it destroyed is gone.
   */
  const [emptying, setEmptying] = useState<{ stage: "asking" | "server"; left: number | null } | null>(null);
  /** Reloads the Trash view alone, without the rest of the library. */
  const [trashReload, setTrashReload] = useState(0);
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);

  const [confirmTrash, setConfirmTrash] = useState<Acting | null>(null);
  /** Empty trash waiting for its confirm, with what the Trash view listed when it was asked. */
  const [confirmEmpty, setConfirmEmpty] = useState<string[] | null>(null);
  const [downloading, setDownloading] = useState(false);
  const [saveProgress, setSaveProgress] = useState<SaveProgress | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  useAppToast(setToast);
  useComputerSyncNotice();
  // Compress on Drive: the photos waiting for the confirm, and the run it started, followed while it lasts.
  const [compressAsk, setCompressAsk] = useState<string[] | null>(null);
  // The video the GIF maker is open for.
  const [gifFor, setGifFor] = useState<string | null>(null);
  // The photos the collage maker is open for.
  const [collageFor, setCollageFor] = useState<string[] | null>(null);
  const [compressRun, setCompressRun] = useState(false);
  const [compressStatus, setCompressStatus] = useState<CompressStatus | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // Escape belongs to the lightbox while it is open.
  const sel = useSelection(
    scrollRef,
    lightboxIdx === null && view !== "myfiles" && view !== "computers",
    () => setConfirmTrash("selection"),
    (uid, at) => view === "photos" && setPhotoMenu({ ...at, target: uid }),
  );
  const { selected } = sel;
  const uidsOf = (acting: Acting) => (acting === "selection" ? [...selected] : acting);
  /** Done with an action: the selection it acted on is let go; one item acted on alone leaves it as it was. */
  const settle = (acting: Acting) => {
    if (acting === "selection") sel.clear();
  };
  const zip = useZipSave(setToast);
  // Whether one of the selection's actions is still working, so the bar can stand
  // down instead of taking a second click on work already in flight. The ref is what
  // actually bars it: the right-click menu offers the same actions and does not wait
  // for a render to know.
  const [selectionBusy, setSelectionBusy] = useState(false);
  const selectionRunning = useRef(false);

  /** Runs one selection action, holding the bar down for as long as it takes. */
  const runSelection = useCallback(async (action: () => Promise<void>) => {
    if (selectionRunning.current) return;
    selectionRunning.current = true;
    setSelectionBusy(true);
    try {
      await action();
    } finally {
      selectionRunning.current = false;
      setSelectionBusy(false);
    }
  }, []);

  const [searchFocused, setSearchFocused] = useState(false);
  const [query, setQuery] = useState("");
  // The file-name terms the search turned into pills, as typed.
  const [namePillTexts, setNamePillTexts] = useState<string[]>([]);
  const [meta, setMeta] = useState<Record<string, NodeMeta>>({});
  const [indexing, setIndexing] = useState(false);
  /** The photos the search index has asked about, so a run cut short picks up with the rest. */
  const indexSettled = useRef(new Set<string>());

  // Search is always on the bar now, so "engaged" is what a focus or a query makes it,
  // and that is what turns the index build on and shows the type row under the bar.
  const searchActive = searchFocused || query.trim().length > 0;
  // The album picker's own search reads the same index.
  const [pickerSearching, setPickerSearching] = useState(false);
  const indexWanted = searchActive || pickerSearching || namePillTexts.length > 0;

  // Once the timeline has loaded (the sidecar is signed in), fill the Explorer
  // "Proton Photos" folder with cloud-photo placeholders. Once per session.
  const mountPopulated = useRef(false);
  useEffect(() => {
    if (!mountPopulated.current && items.length > 0) {
      mountPopulated.current = true;
      void invoke("populate_mount").catch(() => {});
    }
  }, [items.length]);

  // The timeline is read and the Explorer fill started: the host may suspend the page now
  // if the window is in the tray, which it held off while this was under way.
  useEffect(() => {
    if (!loading) void invoke("page_settled").catch(() => {});
  }, [loading]);

  // Which photos are downloaded (hydrated placeholders) so the grid can badge them.
  // Polled, because Explorer can hydrate/free them independently of the app. The host
  // answers from its own background scan with a version, and sends the list only when
  // it moved, so an unchanged library costs neither a copy nor a re-render.
  const [localUids, setLocalUids] = useState<Set<string>>(new Set());
  useEffect(() => {
    let active = true;
    let version: number | null = null;
    const poll = async () => {
      const answer = await invoke<{ version: number; uids: string[] | null }>("hydrated_uids", {
        since: version,
      }).catch(() => null);
      if (!active || !answer) return;
      version = answer.version;
      if (answer.uids) setLocalUids(new Set(answer.uids));
    };
    void poll();
    const id = setInterval(poll, 4000);
    return () => {
      active = false;
      clearInterval(id);
    };
  }, []);

  // Which photos the app keeps its own encrypted copy of. A different set from
  // `localUids` above, and a different place: these never reach the Explorer folder.
  // The sidecar owns the state, so this only watches it.
  const [offlineUids, setOfflineUids] = useState<Set<string>>(new Set());
  const [myFilesTransfer, setMyFilesTransfer] = useState<ReactNode>(null);
  useEffect(() => watchOffline((s) => setOfflineUids(new Set(s.pinned))), []);
  // The photos of the albums kept offline, read when the Offline page opens: an album can hold
  // photos that are on no timeline, and they belong on that page too.
  const [offlineAlbumItems, setOfflineAlbumItems] = useState<TimelineItem[]>([]);
  const offlinePage = !!uidFilter?.offline;
  useEffect(() => {
    if (!offlinePage) return;
    let live = true;
    void (async () => {
      const albums = await rpc<string[]>("offlineAlbums").catch(() => [] as string[]);
      const found: TimelineItem[] = [];
      for (const uid of albums) {
        const rows = await rpc<{ uid: string; captureTime: number }[]>("getAlbumPhotos", { uid }).catch(() => []);
        for (const row of rows) found.push({ uid: row.uid, captureTime: row.captureTime, tags: [] });
      }
      if (live) setOfflineAlbumItems(found);
    })();
    return () => {
      live = false;
    };
  }, [offlinePage]);

  // The single sidecar serves one request at a time, so the background warmer must
  // yield to more urgent work. It pauses while a photo is open (its full-res load) or
  // while the Explorer mount is populating/hydrating (a "mount-busy" signal from Rust),
  // so those own the channel and never wait behind a warm batch.
  const lightboxOpenRef = useRef(false);
  useEffect(() => {
    lightboxOpenRef.current = lightboxIdx !== null;
  }, [lightboxIdx]);

  // The host's sync state, read the way the tray popup reads it: seeded from
  // `sync_busy` because the mount may already be working when the window opens,
  // then following the transitions. It is state rather than a ref alone so the
  // avatar can show it; the warmer keeps reading the ref below, so a transition
  // does not restart its loop.
  const [mountBusy, setMountBusy] = useState(false);
  useEffect(() => {
    let cancelled = false;
    void invoke<boolean>("sync_busy")
      .then((b) => {
        if (!cancelled) setMountBusy(b);
      })
      .catch(() => {
        /* leave it idle if the host cannot say */
      });
    const un = listen<boolean>("mount-busy", (e) => setMountBusy(!!e.payload));
    return () => {
      cancelled = true;
      void un.then((f) => f());
    };
  }, []);

  const mountActivity = useMountActivity();

  const mountBusyRef = useRef(false);
  useEffect(() => {
    mountBusyRef.current = mountBusy;
  }, [mountBusy]);

  // Every thumbnail the warmer decrypts is for the timeline's own grid, so it has
  // no business holding the one channel while the user is looking at something
  // else. This is what made the other views sit there loading: each fetches once on
  // arrival, and that one fetch queued behind a decrypt batch and its pause.
  const offTimelineRef = useRef(false);
  useEffect(() => {
    offTimelineRef.current = view !== "photos";
  }, [view]);

  // Warm the whole thumbnail cache in the background so scrolling to any month is
  // instant instead of decrypting on demand. Gentle: small batches with a pause
  // between, and it stands aside whenever something more urgent needs the sidecar.
  //
  // The timeline arrives a page at a time, and each page starts this again. What was
  // warmed is remembered across those restarts, so a new page carries on where the last
  // pass stopped rather than going back through the whole library from the top, and the
  // pass a new page replaces lets go of its request, so it is dropped from the host's
  // queue instead of waiting there for its turn.
  const warmedRef = useRef(new Set<string>());
  useEffect(() => {
    if (items.length === 0) return;
    const stop = new AbortController();
    const uids = items.map((it) => it.uid);
    (async () => {
      // Kept small so one uninterruptible warm request is only ever a few
      // thumbnails: an interactive call waits at most one short batch, not twelve.
      const BATCH = 4;
      for (const batch of unwarmedBatches(uids, warmedRef.current, BATCH)) {
        if (stop.signal.aborted) break;
        // Stand aside while a photo is open, the mount is hydrating, or another
        // view is on screen and wants the channel for its own data.
        while (
          !stop.signal.aborted &&
          (lightboxOpenRef.current || mountBusyRef.current || offTimelineRef.current)
        ) {
          await new Promise((r) => setTimeout(r, 300));
        }
        if (stop.signal.aborted) break;
        // The sidecar fetches only a couple of missing thumbnails per call and counts
        // what the batch now has cached, so a batch is asked for again until all of it is
        // ready, and remembered only then. One that stops getting further (a photo with
        // no thumbnail, a stalled fetch) is left for a later pass to try again.
        try {
          const whole = await warmWholeBatch(batch, (uids) =>
            rpc<{ ready: number }>("warmThumbnails", { uids }, { signal: stop.signal }),
          );
          if (whole) for (const uid of batch) warmedRef.current.add(uid);
        } catch {
          /* keep warming the rest; a batch let go of is warmed by the next pass */
        }
        await new Promise((r) => setTimeout(r, 400)); // yield to on-screen requests
      }
    })();
    return () => {
      stop.abort();
    };
  }, [items.length]);

  const [account, setAccount] = useState<Account | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsPage, setSettingsPage] = useState<SettingsCategory | undefined>(undefined);
  const [settings, setSettings] = useState<AppSettings>(DEFAULT_SETTINGS);
  // The photos filed in an album, hidden from the timeline when the setting asks: null
  // while not yet known. Read from the last start's copy at once, then fresh.
  const [albumMembers, setAlbumMembers] = useState<Set<string> | null>(null);
  // Whether the saved settings have been read; until then the defaults stand in, and the
  // hide setting is not known either.
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const { setLang } = useLang();
  // The settings as last committed here, for telling a choice from a load: only `updateSettings`
  // reports a difference to the sidecar, never the load, the migration or a value taken in from Drive.
  const settingsRef = useRef<AppSettings>(settings);
  // Set once the choices already made are stamped, so what Drive brings never lands before them.
  const settingsSyncReady = useRef(false);
  // What the window showed of the last pull, handed back on the next so the sidecar can let it go.
  const settingsShown = useRef<{ id: string; t: number }[]>([]);
  const [whatsNewOpen, setWhatsNewOpen] = useState(false);
  const [backupPrompt, setBackupPrompt] = useState<DriveBackupItem[] | null>(null);

  // The open album's header actions, raised into the top bar in the album view.
  // `albumPhotoUids` is lifted from Albums so the top bar's Download can act on the
  // whole album; `albumMoreAt` anchors the More dropdown.
  const [albumPhotoUids, setAlbumPhotoUids] = useState<string[]>([]);
  /** The open shared album's photo uids, for its masthead's Download. */
  const [sharedAlbumPhotoUids, setSharedAlbumPhotoUids] = useState<string[]>([]);
  const [albumMoreAt, setAlbumMoreAt] = useState<{ x: number; y: number } | null>(null);
  // The open album's photo order, and arranging it by hand: the masthead holds the controls,
  // the album view the order being made, so the masthead hands each press down as a command.
  const albumPhotoOrder = useAlbumOrder(albumOpen?.uid ?? null);
  const [photoArranging, setPhotoArranging] = useState(false);
  const [arrangeCommand, setArrangeCommand] = useState<{ kind: "start" | "end" | "done" | "cancel"; n: number }>({
    kind: "done",
    n: 0,
  });
  const [arrangeState, setArrangeState] = useState({ selected: 0, changed: false });
  const arrange = (kind: "start" | "end" | "done" | "cancel") => setArrangeCommand((c) => ({ kind, n: c.n + 1 }));
  useEffect(() => {
    setPhotoArranging(false);
  }, [albumOpen?.uid, view]);
  // The open album's photos' first and last date, which its header shows, and a counter the
  // More menu's "Contents" raises to open the viewer on that list.
  const [albumSpan, setAlbumSpan] = useState<[number, number] | null>(null);
  const [sharedSpan, setSharedSpan] = useState<[number, number] | null>(null);
  const [albumContents, setAlbumContents] = useState(0);
  const [albumSlideshow, setAlbumSlideshow] = useState(0);
  const [addPhotosOpen, setAddPhotosOpen] = useState(false);
  /** Where the open album's "Add photos" choice opens: from the library or from disk. */
  const [addPhotosAt, setAddPhotosAt] = useState<{ x: number; y: number } | null>(null);
  /** Where a right-click on a page's empty space opened its menu. */
  const [backgroundAt, setBackgroundAt] = useState<{ x: number; y: number } | null>(null);
  const [albumRenaming, setAlbumRenaming] = useState(false);
  // Which album the share dialog is for: the open one when the top bar asks, the
  // right-clicked one when the list or the sidebar does. One target serves all three.
  const [albumShareTarget, setAlbumShareTarget] = useState<Album | null>(null);
  const [albumConfirmDelete, setAlbumConfirmDelete] = useState(false);
  const [albumStranded, setAlbumStranded] = useState<number | null>(null);
  const [albumBusy, setAlbumBusy] = useState(false);
  const [pickAlbum, setPickAlbum] = useState<Acting | null>(null);
  /** The photos the label picker is open for, by their Drive link ids. */
  const [pickLabels, setPickLabels] = useState<string[] | null>(null);
  // Creating an album from the sidebar's own "New album" affordance, which the grid
  // offers from its first tile too; both end in a reload that keeps the two in step.
  const [albumCreating, setAlbumCreating] = useState(false);
  // Which album rename and delete act on: the open one when the header asks, the
  // right-clicked one when the list does. One pair of handlers serves both.
  const [albumTarget, setAlbumTarget] = useState<Album | null>(null);

  // The right-click menus. Each holds where the click landed and what it landed on.
  const [albumMenu, setAlbumMenu] = useState<MenuAt<Album> | null>(null);
  const [photoMenu, setPhotoMenu] = useState<MenuAt<string> | null>(null);
  const [renamingPhoto, setRenamingPhoto] = useState<{ uid: string; name: string } | null>(null);
  const [renameBusy, setRenameBusy] = useState(false);
  const [sharingPhoto, setSharingPhoto] = useState<{ uid: string; name: string } | null>(null);

  const [uploadOpen, setUploadOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // Reload everything the account owns: after an upload, and after a restore puts
  // a photo back in the timeline. Stable identity, so the upload poller is not
  // restarted on every render.
  const bumpReload = useCallback(() => setReloadKey((k) => k + 1), []);
  const reloadHidden = hidden.reload;
  // A hidden album deleted from the list leaves its photos hidden one by one.
  const reloadWithHidden = useCallback(() => {
    void reloadHidden();
    bumpReload();
  }, [reloadHidden, bumpReload]);
  // Reads the timeline again and nothing else (no album walk, no search index from the top): for
  // a photo changed on Drive from another device, which the sidecar hears from Drive's event feed.
  const [timelineKey, setTimelineKey] = useState(0);
  const bumpTimeline = useCallback(() => setTimelineKey((k) => k + 1), []);
  // When the last timeline read finished, for the read on the window's return.
  const timelineReadAt = useRef(0);
  // F5 and Ctrl+R read the page again where it is, instead of reloading the window back to the
  // timeline; the shell's Reload asks for the same. Ctrl+Shift+R still reloads the window.
  // Either also refreshes what the shared backup carries, started alongside and not waited for.
  const backupOn = useRef(false);
  backupOn.current = settings.sharedBackup;
  useEffect(() => {
    const userRefresh = () => {
      bumpReload();
      refreshSharedBackup(backupOn.current, navigator.onLine, rpc);
    };
    const onKey = (e: KeyboardEvent) => {
      const refresh = (e.key === "F5" && !e.ctrlKey && !e.shiftKey) || (e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === "r");
      if (!refresh) return;
      e.preventDefault();
      userRefresh();
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("pfp-refresh", userRefresh);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("pfp-refresh", userRefresh);
    };
  }, [bumpReload]);
  const uploads = useUploads(bumpReload);
  // Drops onto the Upload page opened from My files go into that folder.
  useEffect(() => {
    if (!uploadOpen || !uploadInto) return;
    uploads.divertDrops((paths) => void uploadInto.upload(paths));
    return () => uploads.divertDrops(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [uploadOpen, uploadInto]);

  // This window is only mounted while the account is unlocked, so the thumbnail server's
  // token is asked for here and let go on the way out, which is a lock or a sign-out.
  useEffect(() => {
    void connectThumbServer();
    return () => {
      disconnectThumbServer();
      // The photo names the viewer kept go with the session that showed them.
      forgetNames();
    };
  }, []);

  /**
   * Files or a folder picked from this computer and uploaded, into `album` when one is given, the
   * way the Upload page's own buttons do. The page opens first, so a camera's copying shows there.
   */
  async function pickAndUpload(directory: boolean, album?: Album) {
    const wasOpen = uploadOpen;
    openUpload();
    try {
      const paths = await pickForUpload(directory, t("upload.filterName"));
      if (paths.length === 0) {
        if (!wasOpen) setUploadOpen(false);
        return;
      }
      await uploads.start(paths, album && { uid: album.uid, name: album.name });
    } catch (e) {
      setToast(String(e));
    }
  }
  const uploadIntoAlbum = (album: Album) => pickAndUpload(false, album);
  /** Set while the album being named is to take files from this computer once it exists. */
  const uploadIntoCreated = useRef(false);

  // Albums, Shared and the trash are mounted only while they are on screen, so
  // each arrival would start from nothing. Read them once the timeline has
  // settled, and only while the timeline is what is on screen.
  const warm = useWarmViews(!loading && items.length > 0, view === "photos", reloadKey, myFilesOffered(settings));

  // The tray "Sync now" button asks the open window to reload its data (timeline,
  // albums, account), like a manual refresh.
  useEffect(() => {
    const un = listen("refresh-view", () => setReloadKey((k) => k + 1));
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // A photo added, changed, trashed, restored or deleted on Drive from another device.
  useEffect(() => {
    const un = listen("timeline-changed", bumpTimeline);
    return () => {
      void un.then((f) => f());
    };
  }, [bumpTimeline]);

  // The sidecar made pictures of photos Drive keeps no preview of.
  useEffect(() => {
    const un = listen<unknown>("previews-kept", (e) => {
      if (Array.isArray(e.payload)) previewsKept(e.payload.filter((uid): uid is string => typeof uid === "string"));
    });
    return () => {
      void un.then((f) => f());
    };
  }, []);

  // A brief confirmation toast (download results) that clears itself.
  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 4000);
    return () => clearTimeout(id);
  }, [toast]);

  // A drop is accepted anywhere in the window, and the panel it belongs to is usually
  // closed when one lands, so a refused upload says so here instead of nowhere.
  useEffect(() => {
    if (uploads.error) setToast(uploads.error);
  }, [uploads.error]);
  useEffect(() => {
    if (uploads.nothingFound) setToast(t("upload.nothingFound"));
  }, [uploads.nothingFound, t]);
  useEffect(() => {
    if (uploads.notMedia > 0) setToast(tn("upload.notMedia", uploads.notMedia));
  }, [uploads.notMedia, tn]);

  // Account identity and Drive storage, for the avatar arc and the profile menu.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await rpc<Account>("getAccountInfo");
        if (!cancelled) setAccount(info);
      } catch {
        /* the avatar falls back to the email initial */
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    (async () => {
      try {
        const raw = await invoke<string | null>("store_get", { name: "settings" });
        if (raw) {
          // The faces' share with the phone became the shared backup of everything, and the two
          // switches under it mean the scan and the indexing on this PC.
          const merged: AppSettings = { ...DEFAULT_SETTINGS, ...migrateSettings(JSON.parse(raw)) };
          if (!isScanSpeed(merged.scanSpeed)) merged.scanSpeed = null;
          // The sidebar layout is the app's only layout now; one saved off from before still opens it.
          merged.sidebarLayout = true;
          // AMOLED was a palette before it became a switch beside them.
          if (merged.palette === "amoled") {
            merged.palette = "default";
            merged.amoled = true;
          }
          settingsRef.current = merged;
          setSettings(merged);
          if (startView(merged) === "myfiles") setView("myfiles");
          applyTheme(merged.theme, merged.palette, merged.amoled);
          setSeasonalLogo(merged.seasonalLogo);
          if (merged.whatsNewSeen !== WHATS_NEW_ID) setWhatsNewOpen(true);
        } else {
          // A first start has nothing new to compare against.
          const fresh = { ...DEFAULT_SETTINGS, whatsNewSeen: WHATS_NEW_ID };
          settingsRef.current = fresh;
          setSettings(fresh);
          void saveSettings(fresh).catch(() => {});
        }
      } catch {
        // Defaults for now, never saved over what could not be read.
        settingsUnreadable = true;
      }
      setSettingsLoaded(true);
    })();
  }, []);

  // A copy of this PC's own on Drive means a round ran once; a backup turned off after that stays off.
  async function askDriveBackupAfterWhatsNew() {
    if (!driveBackupPromptPossible(settingsRef.current)) return;
    let ownCopy: boolean;
    try {
      ownCopy = (await rpc<{ own: boolean }[]>("driveBackups")).some((b) => b.own);
    } catch {
      return;
    }
    setBackupPrompt(driveBackupPromptItems(settingsRef.current, ownCopy));
  }

  function answerDriveBackupPrompt(turnOn: boolean) {
    setBackupPrompt(null);
    updateSettings({ ...settingsRef.current, driveBackupAsked: true, ...(turnOn ? { sharedBackup: true } : {}) });
  }

  function updateSettings(next: AppSettings) {
    const changed = changedValues(settingsRef.current, next, SYNC_CTX);
    settingsRef.current = next;
    setSettings(next);
    void saveSettings(next).catch(() => {});
    if (changed.length > 0) void rpc("settingsSyncReport", { values: changed }).catch(() => {});
  }

  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // The settings other devices saved to Drive, taken in by the sidecar, shown here and kept.
  const pullSettings = useCallback(async () => {
    if (!settingsSyncReady.current) return;
    try {
      const { applied } = await rpc<{ applied: AppliedValue[] }>("settingsSyncPull", { done: settingsShown.current });
      settingsShown.current = [];
      if (applied.length === 0) return;
      const { next, changed } = applyValues(settingsRef.current, applied, SYNC_CTX);
      if (changed.length > 0) {
        settingsRef.current = next;
        setSettings(next);
        if (changed.some((k) => k === "theme" || k === "palette" || k === "amoled")) {
          applyTheme(next.theme, next.palette, next.amoled);
        }
        if (changed.includes("seasonalLogo")) setSeasonalLogo(next.seasonalLogo);
        void saveSettings(next)
          .catch(() => {})
          .then(() => {
            if (changed.includes("lang")) setLang(next.lang);
          });
      }
      settingsShown.current = applied.map(({ id, t }) => ({ id, t }));
    } catch {
      /* asked again shortly */
    }
  }, [setLang]);

  // The choices made before the feature are stamped once, and from then on what Drive brings is taken.
  useEffect(() => {
    if (!settingsLoaded) return;
    void rpc("albumOrderSeed", { modes: readPhotoOrders(settingsRef.current.albumPhotoOrder) }).catch(() => {});
    void rpc("settingsSyncReport", { seed: true, values: chosenValues(settingsRef.current, SYNC_CTX) })
      .catch(() => {})
      .then(() => {
        settingsSyncReady.current = true;
        void pullSettings();
      });
    const every = window.setInterval(() => void pullSettings(), SETTINGS_PULL_MS);
    return () => window.clearInterval(every);
  }, [settingsLoaded, pullSettings]);

  // Tell the shell it is in the sidebar layout, so the window chrome can step aside:
  // the sidebar rises the full height of the window and owns the brand, and the title
  // bar drops its own duplicate, keeping only the window buttons in the top-right
  // corner. Cleared on sign-out (unmount) so the login screen keeps its normal bar.
  useEffect(() => {
    const root = document.documentElement;
    if (settings.sidebarLayout) {
      root.setAttribute("data-layout", "sidebar");
      root.setAttribute("data-sb-collapsed", settings.sidebarCollapsed ? "true" : "false");
    } else {
      root.removeAttribute("data-layout");
      root.removeAttribute("data-sb-collapsed");
    }
    return () => {
      root.removeAttribute("data-layout");
      root.removeAttribute("data-sb-collapsed");
    };
  }, [settings.sidebarLayout, settings.sidebarCollapsed]);

  // The grid zoom is a persisted preference rather than view state, so the grid
  // reopens at the size the user left it at. Reading and writing both go through
  // `settings`, so there is a single source of truth and it cannot drift.
  const zoom = settings.zoom;
  const setZoom = (next: number) =>
    updateSettings({ ...settings, zoom: Math.min(CELL_SIZES.length - 1, Math.max(0, next)) });
  // The album list carries its own zoom, so widening those cards never changes the photo
  // grid's density and the two are remembered apart.
  const albumZoom = settings.albumZoom;
  const setAlbumZoom = (next: number) =>
    updateSettings({ ...settings, albumZoom: Math.min(ALBUM_SIZES.length - 1, Math.max(0, next)) });

  // How the album list is ordered and drawn, in the settings. The sort and the arrangement ride
  // the shared backup with the other synced settings; the layout stays on this computer.
  const albumSort: AlbumSort = readAlbumSort(settings.albumSort);
  const albumLayout = readAlbumLayout(settings.albumLayout);
  const albumOrder = useMemo(() => readAlbumOrder(settings.albumOrder), [settings.albumOrder]);
  const setAlbumSort = (next: AlbumSort) => updateSettings({ ...settings, albumSort: next });
  const arranging = albumArranging && view === "albums" && !albumOpen && !libraryPage;
  const albumViewActions: MenuAction[] = [
    ...ALBUM_SORTS.map((s) => ({
      key: `sort:${s.key}`,
      label: t(s.labelKey),
      checked: albumSort === s.key,
      onSelect: () => setAlbumSort(s.key),
    })),
    {
      key: "view:grid",
      label: t("albums.viewGrid"),
      checked: albumLayout === "grid",
      separator: true,
      onSelect: () => updateSettings({ ...settings, albumLayout: "grid" }),
    },
    {
      key: "view:list",
      label: t("albums.viewList"),
      checked: albumLayout === "list",
      onSelect: () => updateSettings({ ...settings, albumLayout: "list" }),
    },
    {
      key: "arrange",
      label: t("albums.arrange"),
      separator: true,
      onSelect: () => {
        updateSettings({ ...settings, albumSort: "custom" });
        setAlbumArranging(true);
      },
    },
  ];
  // The open album's photo order. Custom without an order made yet starts arranging, from the order shown.
  const albumPhotoMode: AlbumPhotoOrder = albumPhotoOrder.mode ?? "newest";
  const setPhotoOrder = (order: AlbumPhotoOrder) => {
    if (order === "custom" && albumPhotoOrder.order.length === 0) {
      setPhotoArranging(true);
      return;
    }
    void albumPhotoOrder.setMode(order).catch((e) => setToast(String(e)));
  };
  // Escape ends the rearranging, as Done does.
  useEffect(() => {
    if (!arranging) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setAlbumArranging(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [arranging]);

  // Album membership costs a walk over every album, so only resolve it when the
  // hide setting is actually on. Android takes the same "zero cost when off" path.
  //
  // The timeline waits for it rather than showing album photos that then vanish: the copy
  // from the last start answers at once, and only a first start waits for the walk.
  const hidingAlbumPhotos = useRef(false);
  hidingAlbumPhotos.current = settingsLoaded && settings.hideAlbumPhotos;
  /** How many walks have answered, so the copy from the last start never replaces a fresh answer. */
  const membersAnswered = useRef(0);
  // One walk at a time: a reload, a setting change or a change on Drive during a walk asks for one
  // more walk after it, never a second walk alongside.
  const walkAlbumMembers = useMemo(
    () =>
      coalesced(async () => {
        if (!hidingAlbumPhotos.current) return;
        try {
          const uids = await rpc<string[]>("getAlbumPhotoUids");
          membersAnswered.current++;
          if (hidingAlbumPhotos.current) setAlbumMembers(new Set(uids));
        } catch {
          // Nothing is hidden if membership cannot be resolved, rather than nothing shown.
          if (hidingAlbumPhotos.current) setAlbumMembers((known) => known ?? new Set());
        }
      }),
    [],
  );
  useEffect(() => {
    if (!settingsLoaded) return;
    if (!settings.hideAlbumPhotos) {
      setAlbumMembers(new Set());
      return;
    }
    let cancelled = false;
    const answered = membersAnswered.current;
    (async () => {
      try {
        const cached = await rpc<string[] | null>("cachedAlbumPhotoUids");
        if (!cancelled && membersAnswered.current === answered && cached) setAlbumMembers(new Set(cached));
      } catch {
        /* the walk answers instead */
      }
    })();
    walkAlbumMembers();
    return () => {
      cancelled = true;
    };
  }, [settingsLoaded, settings.hideAlbumPhotos, reloadKey, walkAlbumMembers]);
  // A photo added to an album or taken out of one on another device, or one that arrived already in
  // an album, changes what the timeline hides.
  useEffect(() => {
    if (timelineKey > 0) walkAlbumMembers();
  }, [timelineKey, walkAlbumMembers]);
  /** The timeline can be drawn: what it hides is known. */
  const hidingKnown = settingsLoaded && (!settings.hideAlbumPhotos || albumMembers !== null);

  // Whether the grid has shown a timeline yet. The first read paints page by page; a
  // reload keeps the grid it has until the new timeline is complete, so it never
  // shrinks and grows back.
  const timelineShown = useRef(false);

  useEffect(() => {
    let cancelled = false;
    setError("");
    const progressive = !timelineShown.current;
    (async () => {
      try {
        // Read in pages as the sidecar receives them, so a large library paints its
        // first screen at once and no single answer carries the whole timeline.
        const { run } = await rpc<{ run: number }>("startTimeline");
        const all: TimelineItem[] = [];
        let shown = 0;
        let shownAt = 0;
        for (;;) {
          const page = await rpc<{ items: TimelineItem[]; done: boolean; error: string | null }>(
            "timelinePage",
            { run, offset: all.length, limit: TIMELINE_PAGE },
          );
          if (cancelled) return;
          for (const item of page.items) all.push(item);
          if (page.done) {
            if (page.error && all.length === 0) throw new Error(page.error);
            break;
          }
          // Each paint recounts the months and the filters over everything so far, so
          // the grid is refreshed when the timeline has doubled or every two seconds,
          // not on every page.
          const now = performance.now();
          if (progressive && all.length > shown && (all.length >= shown * 2 || now - shownAt > 2000)) {
            shown = all.length;
            shownAt = now;
            timelineShown.current = true;
            setItems(all.slice());
          }
          if (page.items.length === 0) await new Promise((r) => setTimeout(r, TIMELINE_POLL_MS));
        }
        timelineShown.current = true;
        timelineReadAt.current = Date.now();
        setItems(all);
        setLoading(false);
        // Thumbnails load lazily per visible cell (see thumbStore), so a large
        // library does not pull every thumbnail into memory up front.
      } catch (e) {
        if (!cancelled) {
          setError(String(e));
          setLoading(false);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
    // Re-runs after an upload so new photos appear without a restart, and after a change on Drive.
  }, [reloadKey, timelineKey]);

  // A reload asks for every name again, so a photo renamed elsewhere is found by its new name.
  // A change on Drive asks only for the photos the index has not seen.
  useEffect(() => {
    indexSettled.current = new Set();
  }, [reloadKey]);

  // The SDK has no server-side search, so we build a local index of names and
  // media types. It streams in batches, the first time the search is engaged, and
  // results appear as it fills rather than blocking the grid. Leaving the search
  // pauses it and coming back carries on from there, so the index never stops partway
  // and answers "no matches" for everything past that point.
  useEffect(() => {
    if (!indexWanted) return;
    const todo = unsettledUids(items, indexSettled.current);
    if (todo.length === 0) return;
    let cancelled = false;
    setIndexing(true);
    // Each update copies the whole map and refilters the library, so batches are
    // committed at most every FLUSH_MS (the first at once).
    const FLUSH_MS = 250;
    let pending: Record<string, NodeMeta> = {};
    let flushedAt = 0;
    const flush = () => {
      const batch = pending;
      pending = {};
      flushedAt = performance.now();
      if (Object.keys(batch).length > 0) setMeta((prev) => ({ ...prev, ...batch }));
    };

    (async () => {
      await indexNames(
        todo,
        indexSettled.current,
        (uids) => rpc<IndexedName[]>("getMetadata", { uids }),
        (answer) => {
          for (const r of answer) pending[r.uid] = { name: r.name, mediaType: r.mediaType };
          if (performance.now() - flushedAt >= FLUSH_MS) flush();
        },
        () => cancelled,
      );
      if (!cancelled) {
        flush();
        setIndexing(false);
      }
    })();

    return () => {
      cancelled = true;
      // What was fetched counts as indexed, so it must not be dropped.
      flush();
      // Here rather than past the guard above: an interrupted run never reaches that
      // line, which is what left "Indexing…" on screen for the rest of the session.
      setIndexing(false);
    };
  }, [indexWanted, items]);

  const toggleCategory = useCallback((key: string) => {
    setCategories((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const resetFilter = useCallback(() => {
    setCategories(new Set());
    setMediaType("all");
    setLabelFilter(NO_LABELS);
  }, []);

  const activeFilterCount = categories.size + (mediaType === "all" ? 0 : 1) + labelFilter.keys.length;
  // The Drive copies name photos by link id; the timeline knows them as `volume~link`.
  const byLinkId = useMemo(() => {
    const m = new Map<string, TimelineItem>();
    for (const it of items) m.set(it.uid.slice(it.uid.indexOf("~") + 1), it);
    return m;
  }, [items]);
  const toEntries = useCallback(
    (list: DriveCollection[] | undefined): LibraryEntry[] =>
      (list ?? [])
        .map((c) => {
          const found = c.keys
            .map((k) => byLinkId.get(k))
            .filter((it): it is TimelineItem => !!it)
            .sort((a, b) => b.captureTime - a.captureTime);
          const cover = c.cover ? (byLinkId.get(c.cover)?.uid ?? null) : null;
          return { name: c.name, uids: found.map((it) => it.uid), cover: cover ?? found[0]?.uid ?? null, box: cover ? c.box : null };
        })
        // A person or label whose photos are all gone from the library has nothing to show.
        .filter((e) => e.uids.length > 0),
    [byLinkId],
  );
  // Another device deleted the face data everywhere: face recognition is off here too, as there.
  const facesOffElsewhere = useCallback(() => {
    setSettings((s) => {
      if (!s.localFaces) return s;
      const next = { ...s, localFaces: false };
      void saveSettings(next).catch(() => {});
      return next;
    });
  }, []);
  // Face recognition on this computer, when it is on, stands in for the people the phone saved.
  const localFaces = useLocalFaces(
    settings.localFaces,
    settingsLoaded,
    settings.faceAutoMerge,
    settings.faceFindMore,
    settings.sharedBackup,
    settings.localSearch,
    facesOffElsewhere,
    settings.scanSpeed,
    settings.copyText,
  );
  // The labels kept on this computer: the phone's copies are put together with them on every read.
  const localLabels = useLocalLabels(settingsLoaded && settings.driveLabels);
  const timelineOrder = useMemo(() => new Map(items.map((it, i) => [it.uid, i])), [items]);
  const localEntries = useMemo(() => {
    const toEntry = (person: PersonView): LibraryEntry => {
      const uids = inTimelineOrder(person.uids, timelineOrder);
      const cover = person.cover && timelineOrder.has(person.cover.uid) ? person.cover : null;
      return {
        name: person.name ?? t("faces.unnamed"),
        uids,
        cover: cover?.uid ?? uids[0] ?? null,
        box: cover?.box ?? null,
        personId: person.id,
      };
    };
    const people = localFaces.people;
    const named = (people?.named ?? []).map(toEntry).filter((e) => e.uids.length > 0);
    // An open group's page follows it while it has any photo; the People page lists the ones to name.
    const unnamedInTimeline = (people?.unnamed ?? []).map(toEntry).filter((e) => e.uids.length > 0);
    const unnamed = nameableInTimeline(unnamedInTimeline);
    const hidden = (people?.hidden ?? []).map(toEntry).filter((e) => e.uids.length > 0);
    const byId = new Map([...named, ...unnamed].map((e) => [e.personId!, e]));
    const suggestions = (people?.suggestions ?? [])
      .map((s) => ({ unnamed: byId.get(s.unnamed), named: byId.get(s.named) }))
      .filter((s): s is { unnamed: LibraryEntry; named: LibraryEntry } => !!s.unnamed && !!s.named);
    return { loaded: people !== null, named, unnamed, unnamedInTimeline, hidden, suggestions };
  }, [localFaces.people, timelineOrder, t]);
  const drivePeople = useMemo(() => toEntries(drive?.data?.people), [toEntries, drive]);
  // The people other devices saved show with the scan here off, while the backup is on.
  const peopleEntries = settings.localFaces ? localEntries.named : settings.sharedBackup ? drivePeople : NO_ENTRIES;
  const scanLine = useMemo(() => {
    if (!settings.localFaces || !scanBusy(localFaces.status)) return null;
    const line = statusLine(localFaces.status);
    return line ? t(line.key, line.values) : null;
  }, [settings.localFaces, localFaces.status, t]);
  // A person's page follows the person: new photos join it, a rename retitles it, and when the
  // person is gone (put with another, or left out) the page goes back to the people.
  useEffect(() => {
    const id = uidFilter?.personId;
    if (!id || !localEntries.loaded) return;
    const entry = [...localEntries.named, ...localEntries.unnamedInTimeline].find((e) => e.personId === id);
    if (!entry) {
      goToView("albums");
      setLibraryPage("people");
      return;
    }
    const same =
      entry.name === uidFilter.name &&
      entry.uids.length === uidFilter.uids.size &&
      entry.uids.every((u) => uidFilter.uids.has(u));
    if (!same) setUidFilter({ ...uidFilter, name: entry.name, uids: new Set(entry.uids) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [localEntries]);

  // People picked on the People page, the right-click menu over one, and what it asked for.
  const peopleOn = view === "albums" && libraryPage === "people";
  const peopleSelection = useSelection(scrollRef, peopleOn && lightboxIdx === null);
  const { selected: peopleSel, setSelected: setPeopleSel } = peopleSelection;
  const [peopleMenu, setPeopleMenu] = useState<{ x: number; y: number; entry: LibraryEntry } | null>(null);
  const [mergeFor, setMergeFor] = useState<LibraryEntry | null>(null);
  const [rejectPeople, setRejectPeople] = useState<string[] | null>(null);
  const [hidePeople, setHidePeople] = useState<string[] | null>(null);
  // Set once after another account signed out: its File Explorer folder was turned off, and
  // this many files it downloaded are still in the folder.
  const [explorerOff, setExplorerOff] = useState<number | null>(null);
  useEffect(() => {
    void invoke<number | null>("take_explorer_notice")
      .then((left) => {
        if (left !== null && left !== undefined) setExplorerOff(left);
      })
      .catch(() => {});
  }, []);
  const [peopleBusy, setPeopleBusy] = useState(false);
  // The side panel of photos that might be the person open on screen.
  const [findOpen, setFindOpen] = useState(false);
  // The photos the date editor is open for, and the run it started, followed while it lasts.
  const [dateEditUids, setDateEditUids] = useState<string[] | null>(null);
  const [dateStatus, setDateStatus] = useState<DateEditStatus | null>(null);
  const [dateRun, setDateRun] = useState(false);
  const [dateEditMode, setDateEditMode] = useState<DateEditMode>("set");
  // The photos the place editor is open for; its runs share the date editor's queue.
  const [placeEditUids, setPlaceEditUids] = useState<string[] | null>(null);
  // The photos the description and strip editor is open for; its runs share the queue too.
  const [metaEdit, setMetaEdit] = useState<{ kind: MetaKind; uids: string[] } | null>(null);
  const runKind = useRef<"date" | "place" | "meta">("date");
  const startedRun = (kind: "date" | "place" | "meta" = "date") => {
    runKind.current = kind;
    setDateRun(true);
  };
  const openPlaceEdit = (uids: string[]) => {
    if (uids.length === 0) return;
    setDateEditUids(null);
    setMetaEdit(null);
    setPlaceEditUids(uids);
  };
  const openMetaEdit = (uids: string[], kind: MetaKind) => {
    if (uids.length === 0) return;
    setDateEditUids(null);
    setPlaceEditUids(null);
    setMetaEdit({ kind, uids });
  };
  /** Counts the opens, so each one starts the panel afresh rather than on the last run's result. */
  const [dateEditOpens, setDateEditOpens] = useState(0);
  /** Opens the date editor beside the grid for `uids`; the viewer opens its own beside the photo. */
  const openDateEdit = (uids: string[], mode: DateEditMode = "set") => {
    if (uids.length === 0) return;
    setPlaceEditUids(null);
    setMetaEdit(null);
    setDateEditMode(mode);
    setDateEditUids(uids);
    // While a run goes on the panel keeps following it, and shows how it ended.
    if (!dateRun) setDateEditOpens((n) => n + 1);
  };
  // Compress on Drive: a run a restart cut short is followed too; the grid reloads as copies replace originals.
  useEffect(() => {
    void rpc<CompressStatus>("cloudCompressStatus")
      .then((s) => s.running && setCompressRun(true))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!compressRun) return;
    let stopped = false;
    let seen = 0;
    const ask = async () => {
      try {
        const s = await rpc<CompressStatus>("cloudCompressStatus");
        if (stopped) return;
        setCompressStatus(s);
        if (s.compressed >= seen + 10 || (!s.running && s.compressed > seen)) {
          seen = s.compressed;
          bumpReload();
        }
        if (!s.running) {
          setCompressRun(false);
          setCompressStatus(null);
          setToast(
            t(s.cancelled ? "compress.stopped" : "compress.toast", {
              compressed: s.compressed,
              saved: formatBytes(s.savedBytes),
              kept: s.kept + s.failed,
            }),
          );
          return;
        }
      } catch {
        /* asked again below */
      }
      if (!stopped) window.setTimeout(ask, 1000);
    };
    void ask();
    return () => {
      stopped = true;
    };
  }, [compressRun]);
  async function startCompress(uids: string[]) {
    setCompressAsk(null);
    try {
      await rpc("startCloudCompress", { uids });
      sel.settleAfter(uids);
      setCompressRun(true);
    } catch (e) {
      setToast(String(e));
    }
  }

  // A run a restart cut short carries on by itself in the sidecar: followed here too.
  useEffect(() => {
    void rpc<DateEditStatus>("dateEditStatus")
      .then((s) => s.running && setDateRun(true))
      .catch(() => {});
  }, []);
  useEffect(() => {
    if (!dateRun) return;
    let stopped = false;
    let seen = 0;
    const ask = async () => {
      try {
        const s = await rpc<DateEditStatus>("dateEditStatus");
        if (stopped) return;
        setDateStatus(s);
        // The grid shows each replaced photo at its new place, a few at a time rather than on every one.
        if (s.changed >= seen + 10 || (!s.running && s.changed > seen)) {
          seen = s.changed;
          bumpReload();
        }
        if (!s.running) {
          setDateRun(false);
          setToast(
            t(
              runKind.current === "place" ? "placeEdit.toast" : runKind.current === "meta" ? "metaEdit.toast" : "dateEdit.toast",
              { changed: s.changed, failed: s.failed },
            ),
          );
          return;
        }
      } catch {
        /* asked again below */
      }
      if (!stopped) window.setTimeout(ask, 1000);
    };
    void ask();
    return () => {
      stopped = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dateRun]);
  const allPeople = useMemo(() => [...localEntries.named, ...localEntries.unnamed], [localEntries]);
  useEffect(() => {
    if (view !== "albums" || libraryPage !== "people") setPeopleSel(new Set());
  }, [view, libraryPage]);
  useEffect(() => {
    if (!uidFilter?.personId) setFindOpen(false);
  }, [uidFilter?.personId]);
  // Only people still there stay picked.
  useEffect(() => {
    setPeopleSel((sel) => {
      const ids = new Set(allPeople.map((e) => e.personId!));
      const kept = [...sel].filter((id) => ids.has(id));
      return kept.length === sel.size ? sel : new Set(kept);
    });
  }, [allPeople]);
  peopleSelection.order.current = peopleOn ? allPeople.map((e) => e.personId!) : [];
  const togglePerson = (entry: LibraryEntry, range: boolean) => {
    if (peopleSelection.wasDragging()) return;
    peopleSelection.toggle(entry.personId!, { shiftKey: range });
  };
  /** Puts people together under the named one among them (the one in most photos first). */
  const mergeIntoOne = async (ids: string[]) => {
    const picked = allPeople.filter((e) => ids.includes(e.personId!));
    if (picked.length < 2) return;
    const named = localEntries.named.filter((e) => ids.includes(e.personId!));
    const into = (named[0] ?? [...picked].sort((a, b) => b.uids.length - a.uids.length)[0]).personId!;
    const rest = picked.map((e) => e.personId!).filter((id) => id !== into);
    for (let i = 0; i < rest.length; i++) {
      const params = { from: rest[i], into };
      if (i < rest.length - 1) await rpc("facePersonMerge", params);
      else await localFaces.act("facePersonMerge", params);
    }
  };
  const runPeople = async (action: () => Promise<void>) => {
    if (peopleBusy) return;
    setPeopleBusy(true);
    try {
      await action();
    } catch {
      /* the people stay as they were */
    } finally {
      setPeopleBusy(false);
    }
  };
  const { lang } = useLang();
  const memoryEntries = useMemo(() => {
    const entry = (name: string, uids: string[]): LibraryEntry => ({ name, uids, cover: uids[0] ?? null, box: null });
    return {
      onThisDay: onThisDay(items).map(({ yearsAgo, uids }) => entry(tn("library.yearsAgo", yearsAgo), uids)),
      seasons: seasons(items).map(({ season, year, uids }) => entry(`${t(`library.season.${season}`)} ${year}`, uids)),
    };
  }, [items, t, tn]);
  const labelEntries = useMemo(
    () => toEntries(localLabels.labels.map((l) => ({ name: l.name, keys: l.keys, cover: null, box: null }))),
    [toEntries, localLabels.labels],
  );
  const openLabelPicker = (acting: Acting = "selection") => setPickLabels(uidsOf(acting).map((uid) => uid.slice(uid.indexOf("~") + 1)));
  // The labels with photos, most used first, and each photo's labels: read live from the labels,
  // so a label put on or taken off a photo filters again at once.
  const labelsByUse = useMemo(() => labelUsage(labelEntries), [labelEntries]);
  const labelsOfPhoto = useMemo(() => labelIndex(labelEntries), [labelEntries]);
  const labelNames = useMemo(
    () => new Map(localLabels.labels.map((l) => [labelKey(l.name), l.name])),
    [localLabels.labels],
  );
  // A picked label the account no longer has (deleted, renamed, labels turned off) leaves the filter.
  useEffect(() => {
    if (settings.driveLabels && !localLabels.loaded) return;
    setLabelFilter((f) => pruneLabels(f, localLabels.labels.map((l) => l.name)));
  }, [settings.driveLabels, localLabels.loaded, localLabels.labels]);
  const filterToolRef = useRef<HTMLButtonElement>(null);
  /** Opens the filter panel on `page`: in the sidebar layout under its button at the right. */
  const openFilter = (page: FilterPage) => {
    const from = settings.sidebarLayout
      ? (filterToolRef.current ?? stripSearch.current?.parentElement)?.getBoundingClientRect()
      : undefined;
    setFilterAnchor(from ? { x: from.right, y: from.bottom + 6 } : undefined);
    setFilterPage(page);
    setFilterOpen(true);
  };
  // The page stays as it was while the panel fades out; opening sets it again.
  const closeFilter = useCallback(() => setFilterOpen(false), []);
  const filterShown = useLeaving(filterOpen, FILTER_LEAVE_MS);

  const fold = (text: string) => foldText(text).trim();
  // The label keyword typed at the end of the search ("labels", "labels:beach") offers the
  // labels as chips; the text before it is what the rest of the search reads.
  const labelKeywords = useLabelKeywords();
  const labelSearch = useLabelSearch({
    query,
    setQuery,
    usage: labelsByUse,
    names: labelNames,
    filter: labelFilter,
    setFilter: setLabelFilter,
    keywords: labelKeywords,
    onMore: () => openFilter("labels"),
  });
  const labelTyping = labelSearch.typing;
  const namePills = useNamePills({
    query,
    setQuery,
    pills: namePillTexts,
    setPills: setNamePillTexts,
    off: labelTyping !== null,
  });
  const namePillsFolded = namePills.folded;
  // A label search finds exactly the labelled photos: no content, theme, name or album matches.
  const labelSearching = labelFilter.keys.length > 0 || labelTyping !== null;
  // A quoted or `name:` term asks for that exact text only, so neither content nor theme search runs.
  const contentSearchOff = labelSearching || isExact(query) || namePillTexts.length > 0;
  // A month and a year at the end of the strip's search ("2026 january", "jan 2026") are a
  // date, as on Android: the photos of that month, year, or month of every year. Never inside
  // quotes, nor in the label keyword's text.
  // "yesterday", "last week", "2 weeks ago" in the app's language and in English, as on the phone.
  const datePhraseTable = useMemo(() => datePhrases([t, (key: string) => en[key] ?? ""]), [t, lang]);
  const dateQ = useMemo(
    () =>
      labelTyping
        ? null
        : dateAtEnd(query, lang, { phrases: datePhraseTable, today: new Date(), firstDay: weekStart(locale) }),
    [labelTyping, query, lang, datePhraseTable],
  );
  const textQuery = dateQ ? dateQ.rest : labelTyping ? labelTyping.rest : query;
  // The date a pause in the typing turned into a pill. A date typed after it fills in or replaces its parts.
  const [datePin, setDatePin] = useState<DateQuery | null>(null);
  // People picked into the search as pills: their photos only, every pill at once.
  const [namePins, setNamePins] = useState<{ name: string; uids: Set<string> }[]>([]);
  useEffect(() => {
    if (!dateQ || view === "myfiles") return;
    const id = setTimeout(() => {
      setDatePin((pin) => applyDate(dateQ, pin));
      setQuery(dateQ.rest);
    }, DATE_PILL_MS);
    return () => clearTimeout(id);
  }, [dateQ, view]);
  const activeDate = useMemo(() => (dateQ ? applyDate(dateQ, datePin) : datePin), [dateQ, datePin]);
  const searching = query.trim() !== "" || datePin !== null || namePins.length > 0 || namePillTexts.length > 0;
  // Each photo's people and labels, folded and joined so a quoted phrase never spans two names.
  const namesOfPhoto = useMemo(() => {
    const out = new Map<string, string>();
    for (const entry of [...peopleEntries, ...labelEntries]) {
      const name = foldText(entry.name);
      for (const uid of entry.uids) {
        const had = out.get(uid);
        out.set(uid, had === undefined ? name : had + FIELD + name);
      }
    }
    return out;
  }, [peopleEntries, labelEntries]);
  // A photo's name and type folded once per index entry, not again as each batch comes in.
  const metaFolded = useRef(new WeakMap<NodeMeta, string>());
  const metaTextOf = (m: NodeMeta): string => {
    let text = metaFolded.current.get(m);
    if (text === undefined) {
      text = metaText(m.name, m.mediaType);
      metaFolded.current.set(m, text);
    }
    return text;
  };
  // What a quoted term also reaches, as on the phone: the year, month, kind and categories of a photo.
  const months = useMemo(() => monthNames(lang), [lang]);
  const describedOf = (it: TimelineItem): string =>
    describedText(
      it.captureTime,
      isVideo(it.tags, meta[it.uid]?.mediaType ?? cachedMediaType(it.uid)) ?? false,
      CATEGORIES.filter((c) => it.tags?.some((tg) => c.tags.includes(tg))).map((c) => t(`category.${c.key}`)),
      months,
    );
  const itemByUid = useMemo(() => new Map(items.map((it) => [it.uid, it])), [items]);
  const pickerDescribedOf = useCallback(
    (uid: string) => {
      const it = itemByUid.get(uid);
      return it ? describedOf(it) : undefined;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [itemByUid, meta, months, t],
  );
  // The words read in each photo, kept while the search index and Copy text are both on.
  const photoTextOn = settings.localSearch && settings.copyText;
  // The album picker searches its photos by the same texts and labels.
  const pickerFieldsOf = useCallback(
    (uid: string, namesOff: boolean) => {
      const m = meta[uid];
      return [m ? metaTextOf(m) : undefined, namesOff ? undefined : namesOfPhoto.get(uid)];
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [meta, namesOfPhoto],
  );
  const fileNameOf = (uid: string): string | undefined => {
    const m = meta[uid];
    return m ? nameOfMetaText(metaTextOf(m)) : undefined;
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const pickerNameOf = useCallback(fileNameOf, [meta]);
  const pickerSearch = useMemo<PickerSearch>(
    () => ({
      fieldsOf: pickerFieldsOf,
      nameOf: pickerNameOf,
      describedOf: pickerDescribedOf,
      textOn: photoTextOn,
      labels: labelsByUse,
      labelNames,
      labelsOfPhoto,
      onActive: setPickerSearching,
    }),
    [pickerFieldsOf, pickerNameOf, pickerDescribedOf, photoTextOn, labelsByUse, labelNames, labelsOfPhoto],
  );
  // Comma for any, space for all, a quoted span as one exact term.
  const textAlternatives = useMemo(() => alternatives(textQuery), [textQuery]);
  const hasText = textAlternatives.length > 0;
  const namesSearched = hasText || namePillTexts.length > 0;
  // A quoted term is also looked for in the words read in each photo.
  const textPhrases = useMemo(() => (labelSearching ? [] : quotedPhrases(textAlternatives)), [labelSearching, textAlternatives]);
  const inText = usePhotoText(textPhrases, photoTextOn && textPhrases.length > 0);

  const filtered = useMemo(() => {
    // A person, a label or the offline set is the whole question: no category, search or
    // album hiding narrows it further, as none of their controls is shown with it.
    const ordered = (list: TimelineItem[]) => orderTimeline(list, timelineSort, (it) => meta[it.uid]?.name ?? "");
    if (uidFilter?.favorites) return ordered(items.filter((it) => it.tags?.includes(TAG.Favorite)));
    if (uidFilter) {
      const base = items;
      // An album kept offline can hold photos that are in no timeline: they come from the album.
      const inBase = new Set(base.map((it) => it.uid));
      const extra = uidFilter.offline ? offlineAlbumItems.filter((it) => !inBase.has(it.uid) && !hidden.isPhoto(it.uid)) : [];
      return ordered([...base, ...extra].filter((it) => uidFilter.uids.has(it.uid)));
    }
    // Categories are multi-select: an item matches if it carries a tag from ANY
    // selected category (OR) — the same union a single category already forms over
    // its own tag list (e.g. Live = Live + Motion photos).
    const selectedCats = CATEGORIES.filter((c) => categories.has(c.key));
    let base =
      selectedCats.length > 0
        ? items.filter((it) => selectedCats.some((cat) => it.tags?.some((tg) => cat.tags.includes(tg))))
        : items;

    // Android parity: the album-hide only applies to the unfiltered timeline. A
    // category or label selection (Favorites, Videos, ...) deliberately bypasses it, and so
    // does a search, which looks for photos wherever they are filed.
    if (
      selectedCats.length === 0 &&
      labelFilter.keys.length === 0 &&
      !searching &&
      settings.hideAlbumPhotos &&
      albumMembers &&
      albumMembers.size > 0
    ) {
      base = base.filter((it) => !albumMembers.has(it.uid));
    }

    // The Videos tag is taken as proof when it is there and as nothing when it is not,
    // so an untagged video is not filed under photos for good. What settles those is the
    // media type: from the search index where it has reached, and otherwise from
    // whatever the grid has already resolved for the cells scrolled past.
    if (mediaType !== "all") {
      const wantVideo = mediaType === "video";
      base = base.filter(
        (it) =>
          (isVideo(it.tags, meta[it.uid]?.mediaType ?? cachedMediaType(it.uid)) ?? false) ===
          wantVideo,
      );
    }

    if (activeDate) base = base.filter((it) => inDate(it.captureTime, activeDate));
    for (const pin of namePins) base = base.filter((it) => pin.uids.has(it.uid));
    if (namePillsFolded.length > 0) base = base.filter((it) => matchesNamePills(fileNameOf(it.uid), namePillsFolded));
    if (labelFilter.keys.length > 0) base = base.filter((it) => matchesLabels(it.uid, labelFilter, labelsOfPhoto));
    if (hasText) {
      base = base.filter((it) => {
        // A photo not indexed yet is found only by its people and labels.
        const m = meta[it.uid];
        const text = m ? metaTextOf(m) : undefined;
        return matchesAlternatives(
          textAlternatives,
          [text, labelSearching ? undefined : namesOfPhoto.get(it.uid)],
          textPhrases.length > 0 ? { fields: [describedOf(it)], inText: (phrase) => inText(phrase, it.uid) } : undefined,
          text === undefined ? undefined : nameOfMetaText(text),
        );
      });
    }
    return ordered(base);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, allItems, categories, mediaType, labelFilter, labelsOfPhoto, textAlternatives, labelSearching, activeDate, namePins, namePillsFolded, searching, timelineSort, meta, settings.hideAlbumPhotos, albumMembers, uidFilter, namesOfPhoto, offlineAlbumItems, hidden, textPhrases, inText, months, t]);


  // The photos the Calendar lays out are the timeline's own, hidden ones out, and the ones
  // filed in albums out too while "hide photos in albums" is on.
  const calendarItems = useMemo(
    () =>
      settings.hideAlbumPhotos && albumMembers && albumMembers.size > 0
        ? items.filter((it) => !albumMembers.has(it.uid))
        : items,
    [items, settings.hideAlbumPhotos, albumMembers],
  );

  // What the phone's copies are read for, from the settings: each kind on its own switch.
  const readKinds = driveReadKinds(settings);
  const driveKinds = `${readKinds.faces}:${readKinds.labels}:${readKinds.search}:${readKinds.faceData}`;
  // Detailed diagnostics: every photo and file step noted, not only the slow ones.
  useEffect(() => {
    if (!settingsLoaded) return;
    void rpc("diagSetDetailed", { on: settings.diagDetailed }).catch(() => {});
    void invoke("diag_set_detailed", { on: settings.diagDetailed }).catch(() => {});
  }, [settingsLoaded, settings.diagDetailed]);

  // Compression on upload, as Settings has it: the sidecar decides each file by it.
  useEffect(() => {
    if (!settingsLoaded) return;
    void rpc("uploadCompressionSet", {
      photos: settings.compressPhotos,
      hdr: settings.compressHdr,
      tier: settings.compressTier,
      videos: settings.compressVideos,
      videoTier: settings.compressVideoTier,
      codec: settings.compressCodec,
      local: settings.compressLocal,
    }).catch(() => {});
  }, [
    settingsLoaded,
    settings.compressPhotos,
    settings.compressHdr,
    settings.compressTier,
    settings.compressVideos,
    settings.compressVideoTier,
    settings.compressCodec,
    settings.compressLocal,
  ]);

  // The shared backup reads the same kinds each round before it saves this computer's copies.
  useEffect(() => {
    if (!settingsLoaded) return;
    void rpc("sharedBackupSet", {
      on: settings.sharedBackup,
      // With the backup on, the face copies are read with face recognition off too: a delete of
      // the face data everywhere made on another device reaches this PC through them.
      ...readKinds,
    }).catch(() => {});
  }, [settingsLoaded, settings.sharedBackup, driveKinds]);
  const loadDrive = useCallback(
    (refresh: boolean) => {
      // A read over data already shown keeps showing it, and a failed one leaves it be.
      setDrive((d) => ({ state: "loading", data: d?.data ?? null, at: d?.at ?? 0 }));
      rpc<DriveCollections>("getDriveCollections", {
        refresh,
        // Faces found on this PC are set beside the phone's, so its copy is read for them too.
        ...readKinds,
      })
        .then((data) => {
          setDrive({ state: "ready", data, at: Date.now() });
          void pullSettings();
        })
        .catch(() =>
          setDrive((d) => (d?.data ? { ...d, state: "ready" } : { state: "failed", data: null, at: d?.at ?? 0 })),
        );
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [driveKinds],
  );
  // Read once the library is in, and again whenever the switches change what is read.
  const driveKindsRead = useRef<string | null>(null);
  useEffect(() => {
    if (!settingsLoaded || items.length === 0) return;
    if (driveKindsRead.current === driveKinds) return;
    driveKindsRead.current = driveKinds;
    loadDrive(false);
  }, [settingsLoaded, items.length, driveKinds, loadDrive]);
  // Kept fresh: the phone may save new copies at any time. A look costs a folder listing; only
  // a copy whose revision changed is downloaded again.
  const driveAt = useRef(0);
  driveAt.current = drive?.at ?? 0;
  useEffect(() => {
    if (!settingsLoaded) return;
    const every = window.setInterval(() => loadDrive(true), DRIVE_REFRESH_MS);
    // Back in front: the photos feed looks now, and the timeline is read again here only when the
    // feed is not to be trusted and the last read is over a minute old.
    const timelineBack = () =>
      void timelineReadOnReturn(timelineReadAt.current, navigator.onLine, (m) => rpc<{ healthy: boolean }>(m)).then(
        (again) => again && bumpTimeline(),
      );
    const onFocus = () => {
      // The shared backup looks whether another device saved something; it asks Drive at most once a minute.
      void rpc("sharedBackupCheck").catch(() => {});
      timelineBack();
      if (driveAt.current > 0 && Date.now() - driveAt.current > DRIVE_REFRESH_ON_FOCUS_MS) loadDrive(true);
    };
    // The quick look runs only while the window is on screen; the host says so as the window goes
    // to the tray and back, and the page says how it starts (a launch into the tray never shows it).
    const shown = () => void rpc("sharedBackupShown", { shown: document.visibilityState === "visible" }).catch(() => {});
    shown();
    const onShown = () => {
      shown();
      if (document.visibilityState === "visible") {
        void rpc("sharedBackupCheck").catch(() => {});
        timelineBack();
      }
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onShown);
    return () => {
      window.clearInterval(every);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onShown);
    };
  }, [settingsLoaded, loadDrive, bumpTimeline]);

  // Search by what a photo shows: the phone's index on Drive, asked once the typing settles.
  const copyPhotos = drive?.data?.searchPhotos ?? 0;
  const semanticOn = settings.localSearch ? (localFaces.status?.search?.indexed ?? 0) > 0 : searchOnOffer(settings, copyPhotos);
  // With indexing off the query is embedded by the text model, fetched once the copies hold vectors.
  const textModelNeeded = searchFromCopiesOnly(settings, copyPhotos);
  // Fetched only off a metered connection, as the phone does, so it is asked again while it is held.
  useEffect(() => {
    if (!textModelNeeded) return;
    let live = true;
    let timer = 0;
    const ask = async () => {
      const status = await rpc<{ state: string }>("semanticModelDownload", { whenUnmetered: true }).catch(() => null);
      if (live && status?.state === "absent") timer = window.setTimeout(ask, TEXT_MODEL_RETRY_MS);
    };
    void ask();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [textModelNeeded]);
  const [semanticHits, setSemanticHits] = useState<TimelineItem[]>([]);
  // The themes (Food, Beach, ...) of the same index: asked while the Collection is open or a typed
  // word names one, and again while the classification catches up or the index grows.
  const [themeReply, setThemeReply] = useState<ThemesReply | null>(null);
  const themeSlug = useMemo(
    () => (semanticOn && !contentSearchOff ? matchTheme(textQuery) : null),
    [semanticOn, contentSearchOff, textQuery],
  );
  const themesWanted =
    semanticOn && ((view === "albums" && libraryPage === "collection") || themeSlug !== null);
  const indexedPhotos = settings.localSearch ? (localFaces.status?.search?.indexed ?? 0) : copyPhotos;
  useEffect(() => {
    if (!themesWanted) return;
    let live = true;
    let timer: number | undefined;
    const ask = () =>
      rpc<ThemesReply>("themes").then(
        (reply) => {
          if (!live) return;
          setThemeReply(reply);
          if (reply.syncing) timer = window.setTimeout(ask, THEMES_POLL_MS);
        },
        () => undefined,
      );
    ask();
    return () => {
      live = false;
      window.clearTimeout(timer);
    };
  }, [themesWanted, indexedPhotos]);
  const themeGroups = semanticOn ? (themeReply?.themes ?? []) : [];
  useEffect(() => {
    const q = textQuery.trim();
    if (!semanticOn || contentSearchOff || q.length < SEMANTIC_MIN_CHARS) {
      setSemanticHits([]);
      return;
    }
    let live = true;
    const id = window.setTimeout(() => {
      rpc<{ key: string; score: number }[]>("semanticSearch", { query: q }).then(
        (hits) => {
          if (!live) return;
          setSemanticHits(hits.map((h) => byLinkId.get(h.key)).filter((it): it is TimelineItem => !!it));
        },
        () => live && setSemanticHits([]),
      );
    }, SEMANTIC_SETTLE_MS);
    return () => {
      live = false;
      window.clearTimeout(id);
    };
  }, [semanticOn, contentSearchOff, textQuery, byLinkId]);
  /** The photos found by what they show and not already by their words, narrowed as the rest. */
  const semanticItems = useMemo(() => {
    // A theme the query names comes first, best match first, then what the words describe.
    const named = themeSlug ? themePhotos(themeGroups, themeSlug, byLinkId) : [];
    const candidates = named.length > 0 ? [...named, ...semanticHits] : semanticHits;
    if (candidates.length === 0 || !searching || uidFilter) return [];
    const shownAlready = new Set(filtered.map((it) => it.uid));
    const selectedCats = CATEGORIES.filter((c) => categories.has(c.key));
    const seen = new Set<string>();
    return candidates.filter(
      (it) =>
        !shownAlready.has(it.uid) &&
        !seen.has(it.uid) &&
        (seen.add(it.uid), true) &&
        (!activeDate || inDate(it.captureTime, activeDate)) &&
        namePins.every((pin) => pin.uids.has(it.uid)) &&
        matchesNamePills(fileNameOf(it.uid), namePillsFolded) &&
        (selectedCats.length === 0 || selectedCats.some((cat) => it.tags?.some((tg) => cat.tags.includes(tg)))) &&
        (mediaType === "all" ||
          (isVideo(it.tags, meta[it.uid]?.mediaType ?? cachedMediaType(it.uid)) ?? false) === (mediaType === "video")),
    );
  }, [semanticHits, themeSlug, themeGroups, byLinkId, searching, uidFilter, filtered, activeDate, namePins, namePillsFolded, categories, mediaType, meta]);
  /** What the grid shows, in its order: the photos found by their words, then by what they show.
   *  The viewer and the selection walk this. */
  const shown = useMemo(
    () => (semanticItems.length > 0 ? [...filtered, ...semanticItems] : filtered),
    [filtered, semanticItems],
  );
  const hiddenPhotos = useMemo(
    () => allItems.filter((it) => hidden.photos.has(it.uid.slice(it.uid.lastIndexOf("~") + 1))),
    [allItems, hidden],
  );
  // The Hidden grid takes the timeline's sort and its category and media filters, as the timeline shows them.
  const hiddenShown = useMemo(
    () =>
      orderTimeline(
        narrowByFilter(
          hiddenPhotos,
          CATEGORIES.filter((c) => categories.has(c.key)).map((c) => c.tags),
          mediaType,
          (it) => isVideo(it.tags, meta[it.uid]?.mediaType ?? cachedMediaType(it.uid)),
        ),
        timelineSort,
        (it) => meta[it.uid]?.name ?? "",
      ),
    [hiddenPhotos, categories, mediaType, timelineSort, meta],
  );
  const hiddenFilterCount = categories.size + (mediaType === "all" ? 0 : 1);
  const hiddenTools = view === "albums" && libraryPage === "hidden" && hiddenAccess !== "locked";
  // On the Hidden page the viewer walks the hidden photos, and closing it leaves the page where it was.
  const viewerList = hiddenTools ? hiddenShown : shown;
  const hiddenToolButtons = hiddenTools && (
    <div className="g-tools">
      <button
        className="g-tool"
        onClick={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setToolMenu({ kind: "sort", x: r.right, y: r.bottom + 6 });
        }}
        title={t("sort.title")}
      >
        <SortIcon size={18} />
        <ChevronDownIcon size={15} />
      </button>
      <button
        ref={filterToolRef}
        data-filter-trigger
        className={`g-tool${hiddenFilterCount > 0 || filterOpen ? " on" : ""}`}
        onClick={() => (filterOpen ? closeFilter() : openFilter("filters"))}
        title={t("filter.title")}
        aria-expanded={filterOpen}
      >
        <FilterIcon size={16} />
        {hiddenFilterCount > 0 && <span className="g-toolbadge">{hiddenFilterCount}</span>}
        <ChevronDownIcon size={15} />
      </button>
    </div>
  );
  // A photo to open in the viewer as soon as the list it was opened into is on screen.
  const [openOnShow, setOpenOnShow] = useState<string | null>(null);
  useEffect(() => {
    if (!openOnShow || view !== "photos") return;
    const at = shown.findIndex((f) => f.uid === openOnShow);
    if (at < 0) return;
    setOpenOnShow(null);
    setLightboxIdx(at);
  }, [openOnShow, view, shown]);

  // On the My files page the strip's search looks for names there, and lists the library's own
  // results beside them, from the same search the timeline runs.
  const [myFilesFocus, setMyFilesFocus] = useState<MyFilesFocus | null>(null);
  const [myFilesOnly, setMyFilesOnly] = useState(false);
  const [myFilesFound, setMyFilesFound] = useState<{ hits: MyFilesHit[]; complete: boolean } | null>(null);
  const [myFilesHitThumbs, setMyFilesHitThumbs] = useState<Record<string, string>>({});
  const myFilesQuery = view === "myfiles" ? query.trim() : "";
  useEffect(() => {
    setMyFilesFound(null);
    if (!myFilesQuery) return;
    const stop = new AbortController();
    const id = window.setTimeout(async () => {
      for (;;) {
        const result = await myFilesApi.search(myFilesQuery, MY_FILES_HITS, stop.signal).catch(() => null);
        if (stop.signal.aborted || !result) return;
        setMyFilesFound({ hits: result.hits, complete: result.complete || !searchGoesOn(result, myFilesQuery) });
        if (!searchGoesOn(result, myFilesQuery)) return;
      }
    }, SEMANTIC_SETTLE_MS);
    return () => {
      stop.abort();
      window.clearTimeout(id);
    };
  }, [myFilesQuery]);
  useEffect(() => {
    const wanted = (myFilesFound?.hits ?? []).filter((h) => h.isMedia && !(h.uid in myFilesHitThumbs)).map((h) => h.uid);
    if (wanted.length === 0) return;
    const stop = new AbortController();
    void myFilesApi
      .thumbs(wanted.slice(0, 48), stop.signal)
      .catch(() => (stop.signal.aborted ? null : ({} as Record<string, string>)))
      .then((got) => {
        if (!got) return;
        setMyFilesHitThumbs((before) => ({ ...before, ...Object.fromEntries(wanted.slice(0, 48).map((uid) => [uid, got[uid] ?? ""])) }));
      });
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myFilesFound]);
  const photoHits = useMemo(
    () => (myFilesQuery && searching && !myFilesOnly ? shown.slice(0, PHOTO_HITS) : []),
    [myFilesQuery, searching, myFilesOnly, shown],
  );
  const photoHitUids = useMemo(() => photoHits.map((it) => it.uid), [photoHits]);
  const photoHitThumbs = useThumbnails(photoHitUids);
  /** A name found in My files: its folder opened there, with it selected. */
  const openMyFilesHit = (hit: MyFilesHit) => {
    stripSearch.current?.blur();
    setQuery("");
    setSettingsOpen(false);
    setUploadOpen(false);
    setMyFilesFocus({ folderUid: hit.parentUid, uid: hit.uid, folderPath: hit.parentPath });
  };
  /** A photo found beside them: the library's results opened on it, as the search does. */
  const openPhotoHit = (uid: string) => {
    stripSearch.current?.blur();
    setSettingsOpen(false);
    setUploadOpen(false);
    setLibraryPage(null);
    setUidFilter(null);
    setView("photos");
    setOpenOnShow(uid);
  };
  const myFilesHits = myFilesFound?.hits ?? [];
  const myFilesDropdown =
    view === "myfiles" && query.trim() ? (
      <>
        <button className="mfs-scope" aria-pressed={myFilesOnly} onClick={() => setMyFilesOnly((on) => !on)}>
          <span className={`lp-mark ${myFilesOnly ? "all" : "none"}`}>{myFilesOnly ? <CheckIcon size={12} /> : null}</span>
          {t("myFilesView.onlyMyFiles")}
        </button>
        <div className="mfs-head">{t("myFilesView.title")}</div>
        {myFilesHits.map((hit) => (
          <button key={hit.uid} className="g-strip-option" onClick={() => openMyFilesHit(hit)}>
            <span className="mfs-th">
              {myFilesHitThumbs[hit.uid] ? (
                <img src={myFilesHitThumbs[hit.uid]} alt="" draggable={false} />
              ) : hit.isMedia && myFilesHitThumbs[hit.uid] === undefined ? (
                <span className="g-skel mfs-skelfill" />
              ) : hit.kind === "folder" ? (
                <FolderIcon size={18} />
              ) : (
                <FileIcon size={18} />
              )}
            </span>
            <span className="g-strip-optlabel">{hit.name}</span>
            <span className="g-strip-optkind">
              {hit.parentPath ? hit.parentPath.split("/").join(" › ") : t("myFilesView.title")}
            </span>
          </button>
        ))}
        {!myFilesFound &&
          [0, 1, 2].map((i) => (
            <div key={i} className="g-strip-option mfs-skel" aria-hidden>
              <span className="mfs-th">
                <span className="g-skel mfs-skelfill" />
              </span>
              <span className="g-skel mfv-skelline" />
            </div>
          ))}
        {!myFilesFound?.complete ? (
          <div className="mfs-more">{t("myFilesView.searching")}</div>
        ) : (
          myFilesHits.length === 0 && <div className="mfs-more">{t("myFilesView.noHits")}</div>
        )}
        {!myFilesOnly && (
          <>
            <div className="mfs-head">{t("nav.photos")}</div>
            {photoHits.map((it) => (
              <button key={it.uid} className="g-strip-option" onClick={() => openPhotoHit(it.uid)}>
                <span className="mfs-th">
                  {photoHitThumbs[it.uid] ? <img src={photoHitThumbs[it.uid]!} alt="" draggable={false} /> : <ImageIcon size={18} />}
                </span>
                <span className="g-strip-optlabel">{meta[it.uid]?.name ?? ""}</span>
                <span className="g-strip-optkind">{albumDateLabel(it.captureTime)}</span>
              </button>
            ))}
            {photoHits.length === 0 && <div className="mfs-more">{t("photos.noMatches")}</div>}
          </>
        )}
      </>
    ) : undefined;

  // The places, newest photos first and a batch at a time, so the map fills as they come. Once
  // the map has been opened, photos that arrive later are looked up too, and only they are.
  // The progress line shows only while places are read from Drive: the ones this computer has
  // read before come from its cache in a moment, and counting through them read as a search
  // starting over on every launch.
  const placesAsked = useRef(new Set<string>());
  const placesFound = useRef(new Map<string, { lat: number; lon: number }>());
  const placesBusy = useRef(false);
  const placesShown = useRef({ count: -1, finished: false });
  const [placesRound, setPlacesRound] = useState(0);
  // A photo whose request failed, or whose file is still being read for a place, is asked about again later.
  const placesRetries = useRef<PlaceRetries | null>(null);
  if (!placesRetries.current) {
    placesRetries.current = new PlaceRetries((uids) => {
      for (const uid of uids) placesAsked.current.delete(uid);
      setPlacesRound((n) => n + 1);
    });
  }
  useEffect(() => () => placesRetries.current?.stop(), []);
  useEffect(() => {
    if (libraryPage === "map") placesRetries.current?.resume();
    else placesRetries.current?.pause();
  }, [libraryPage]);
  useEffect(() => {
    if ((libraryPage !== "map" && placesAsked.current.size === 0) || placesBusy.current || items.length === 0) return;
    const fresh = items.map((it) => it.uid).filter((uid) => !placesAsked.current.has(uid));
    if (fresh.length === 0) return;
    placesBusy.current = true;
    fresh.forEach((uid) => placesAsked.current.add(uid));
    const takenAt = new Map(items.map((it) => [it.uid, it.captureTime]));
    const publish = (done: number, finished: boolean, reading: boolean) => {
      // A round asking again about files still being read redraws the map only when it found a place.
      const shown = placesShown.current;
      if (!reading && shown.finished && placesFound.current.size === shown.count) return;
      placesShown.current = { count: placesFound.current.size, finished };
      const points: MapPoint[] = [];
      for (const [uid, at] of placesFound.current) points.push({ uid, ...at, captureTime: takenAt.get(uid) ?? 0 });
      setPlaces({ points, done, total: fresh.length, finished, reading });
    };
    void (async () => {
      let reading = false;
      const pending: string[] = [];
      const failed: string[] = [];
      for (let at = 0; at < fresh.length; at += PLACES_BATCH) {
        const batch = fresh.slice(at, at + PLACES_BATCH);
        const found = await rpc<{ points: { uid: string; lat: number; lon: number }[]; read: number; pending?: string[] }>(
          "getLocations",
          { uids: batch },
        ).catch(() => null);
        if (found) {
          for (const f of found.points) placesFound.current.set(f.uid, { lat: f.lat, lon: f.lon });
          pending.push(...(found.pending ?? []));
          if (found.read > 0) reading = true;
        } else {
          failed.push(...batch);
        }
        const done = Math.min(fresh.length, at + PLACES_BATCH);
        publish(done, done >= fresh.length, reading);
      }
      placesBusy.current = false;
      placesRetries.current?.settle(pending, failed);
      // Photos that arrived while this round ran are taken in the next.
      setPlacesRound((n) => n + 1);
    })();
  }, [libraryPage, items, placesRound]);
  // A photo moved to the trash or hidden leaves the map with the timeline.
  const mapPoints = useMemo(() => {
    if (!places) return [];
    const present = new Set(items.map((it) => it.uid));
    return places.points.filter((p) => present.has(p.uid));
  }, [places, items]);

  // The shortcut row over the album list, in the Android app's order where they overlap.
  const themeCards = useMemo(
    () => themeEntries(themeGroups, byLinkId, (slug) => t(themeNameKey(slug))),
    [themeGroups, byLinkId, t],
  );
  const collectionSections: CollectionSection[] = [
    { key: "people", title: t("library.people"), entries: peopleEntries, onSeeAll: () => setLibraryPage("people") },
    {
      key: "themes",
      title: t("library.themes"),
      entries: themeCards.slice(0, THEME_ROW_LIMIT),
      onSeeAll: () => setCollectionSection("themes"),
    },
    {
      key: "onthisday",
      title: t("library.onThisDay"),
      entries: memoryEntries.onThisDay,
      onSeeAll: () => setCollectionSection("onthisday"),
    },
    {
      key: "seasons",
      title: t("library.seasons"),
      entries: memoryEntries.seasons,
      onSeeAll: () => setCollectionSection("seasons"),
    },
  ];
  const librarySelected: string | null =
    view === "shared"
      ? "shared"
      : view === "albums" && libraryPage
        ? libraryPage
        : view === "albums" && albumOpen && hidden.isAlbum(albumOpen.uid)
          ? "hidden"
        : view === "photos" && uidFilter
          ? uidFilter.favorites
            ? "favorites"
            : uidFilter.back === "albums"
              ? "offline"
              : uidFilter.back
          : null;
  // Which screen this is, in a word, written into the app's log as it changes: a profile run
  // reads it to say what the app was showing when it measured what it measured. Only fixed
  // screen names, never a person, album or photo.
  const screen =
    lightboxIdx !== null
      ? "viewer"
      : settingsOpen
        ? "settings"
        : view === "photos" && uidFilter
          ? uidFilter.personId
            ? "person_photos"
            : uidFilter.favorites
              ? "favorites"
              : uidFilter.offline
                ? "offline"
                : "filtered_photos"
          : view === "albums"
            ? albumOpen
              ? "album"
              : (libraryPage ?? "albums")
            : view;
  useEffect(() => {
    void invoke("screen_note", { screen }).catch(() => {});
  }, [screen]);
  /** A library page, opened from any view: the sidebar's shortcuts sit beside every page,
   *  not only on the Albums tab the tiles live on. */
  const openLibrary = (page: LibraryPageKind) => {
    goToView("albums");
    setCollectionSection(null);
    setLibraryPage(page);
  };
  const libraryTilesAll: Tile[] = [
    {
      key: "collection",
      label: t("library.collection"),
      icon: <CollectionsIcon size={18} />,
      onClick: () => openLibrary("collection"),
    },
    {
      key: "shared",
      label: t("nav.shared"),
      icon: <NavSharedIcon size={18} />,
      badge: invitations.length > 0,
      // The invitations are listed with what is shared with the reader, so that side opens.
      onClick: () => {
        if (invitations.length > 0) setSharedTab("with");
        goToView("shared");
      },
    },
    { key: "map", label: t("library.map"), icon: <MapIcon size={18} />, onClick: () => openLibrary("map") },
    {
      key: "calendar",
      label: t("library.calendar"),
      icon: <CalendarViewIcon size={18} />,
      onClick: () => {
        if (readCalendarLayout(settings.calendarLayout) === "scroll") setCalendarMonth(null);
        openLibrary("calendar");
      },
    },
    {
      key: "people",
      label: t("library.people"),
      icon: <FaceIcon size={18} />,
      onClick: () => openLibrary("people"),
    },
    {
      key: "labels",
      label: t("library.labels"),
      icon: <LabelIcon size={18} />,
      onClick: () => openLibrary("labels"),
    },
    {
      key: "offline",
      label: t("library.offline"),
      icon: <OfflinePinIcon size={18} />,
      onClick: () => openFiltered({ name: t("library.offline"), uids: new Set(offlineUids), back: "albums", offline: true }),
    },
    { key: "hidden", label: t("library.hidden"), icon: <LockIcon size={18} />, onClick: () => openLibrary("hidden") },
  ];
  const libraryTiles = libraryTilesAll.filter(
    (tile) =>
      (tile.key !== "people" || peopleOnOffer(settings, drivePeople.length)) &&
      (tile.key !== "labels" || settings.driveLabels),
  );
  /** The sidebar's groups: the photos themselves, the ways into them, and the tools. */
  const fromTiles = (keys: string[]): SidebarEntry[] =>
    keys.flatMap((key) => {
      const tile = libraryTiles.find((x) => x.key === key);
      return tile
        ? [{ key, label: tile.label, icon: tile.icon, badge: tile.badge, selected: librarySelected === key, onClick: tile.onClick }]
        : [];
    });
  // My files, at the top of the sidebar while its switch is on. Its uids never reach the state above.
  const myFilesOn = myFilesOffered(settings);
  const trashPrefs = readTrashPrefs(settings.trashView);
  /** Where the Trash view puts its sort, filter and layout tools, in the page head. */
  const [trashTools, setTrashTools] = useState<HTMLDivElement | null>(null);
  const [myFilesPlace, setMyFilesPlace] = useState<MyFilesPlace>("files");
  useEffect(() => {
    if (myFilesOn || (view !== "myfiles" && view !== "computers")) return;
    // Turned off from Settings: the page under it changes, and Settings stays open.
    if (settingsOpen) {
      if (view === "myfiles") setQuery("");
      setView("photos");
    } else goToView("photos");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [myFilesOn, view]);
  const myFilesSection: SidebarSection[] = myFilesOn
    ? [
        {
          key: "myfiles",
          title: t("myFilesView.title"),
          entries: [
            {
              key: "myfiles",
              label: t("myFilesView.title"),
              icon: <FolderIcon size={19} />,
              selected: view === "myfiles" && myFilesPlace === "files",
              onClick: () => {
                goToView("myfiles");
                if (myFilesPlace !== "files") setMyFilesFocus({ folderUid: "", uid: "" });
              },
            },
            {
              key: "myfilesOffline",
              label: t("myFilesView.offlineFiles"),
              icon: <OfflinePinIcon size={19} />,
              selected: view === "myfiles" && myFilesPlace === "offline",
              onClick: () => {
                goToView("myfiles");
                setMyFilesFocus({ folderUid: OFFLINE_FOLDER, uid: "" });
              },
            },
            {
              key: "myfilesShared",
              label: t("nav.shared"),
              icon: <NavSharedIcon size={19} />,
              selected: view === "myfiles" && myFilesPlace === "shared",
              onClick: () => {
                goToView("myfiles");
                setMyFilesFocus({ folderUid: SHARED_BY_ME, uid: "" });
              },
            },
            {
              key: "computers",
              label: t("computers.title"),
              icon: <ComputerIcon size={19} />,
              selected: view === "computers" || (view === "myfiles" && myFilesPlace === "computers"),
              onClick: () => goToView("computers"),
            },
          ],
        },
      ]
    : [];
  const sidebarBottom: SidebarEntry[] = [
    {
      key: "trash",
      label: t("nav.trash"),
      icon: <NavTrashIcon size={19} />,
      selected: view === "trash",
      onClick: () => goToView("trash"),
    },
  ];
  const sidebarSections: SidebarSection[] = [
    ...myFilesSection,
    {
      key: "photos",
      title: t("nav.photos"),
      entries: [
        {
          key: "library",
          label: t("nav.library"),
          icon: <NavPhotosIcon size={19} />,
          selected: view === "photos" && !uidFilter,
          onClick: () => goToView("photos"),
        },
        {
          key: "favorites",
          label: t("library.favorites"),
          icon: <HeartIcon size={18} />,
          selected: librarySelected === "favorites",
          onClick: () => openFiltered({ name: t("library.favorites"), uids: new Set(), back: "albums", favorites: true }),
        },
      ],
    },
    {
      key: "collections",
      title: t("sidebar.collections"),
      nested: true,
      entries: [
        {
          key: "albums",
          label: t("nav.albums"),
          icon: <NavAlbumsIcon size={19} />,
          selected: view === "albums" && !librarySelected,
          onClick: () => goToView("albums"),
        },
        ...fromTiles(["shared", "people", "labels", "map", "calendar", "collection", "offline"]),
      ],
    },
    {
      key: "utilities",
      title: t("sidebar.utilities"),
      nested: true,
      entries: [
        {
          key: "duplicates",
          label: t("sidebar.duplicates"),
          icon: <ContentCopyIcon size={18} />,
          selected: librarySelected === "duplicates",
          onClick: () => openLibrary("duplicates"),
        },
        {
          key: "fixdates",
          label: t("fixDates.title"),
          icon: <CalendarIcon size={18} />,
          selected: librarySelected === "fixdates",
          onClick: () => openLibrary("fixdates"),
        },
        ...fromTiles(["hidden"]),
      ],
    },
  ];

  // What the viewer's filmstrip and contents list walk: the same order the grid
  // shows, so stepping through the viewer and scrolling the grid agree. Memoised
  // because the viewer takes the array's identity as "the list changed", and a
  // fresh one built on every render would restart its thumbnail loading.
  const viewerItems = useMemo(
    () => viewerList.map((it) => ({ uid: it.uid, name: meta[it.uid]?.name, video: videoKind(it) === "video" })),
    [viewerList, meta],
  );

  // Un-favouriting under the Favorites filter drops the open photo out of the
  // grid. A stale index then renders no lightbox while still holding the grid's
  // keys and marquee disabled, so pull it back in range (or close).
  useEffect(() => {
    setLightboxIdx((i) =>
      i === null || i < viewerList.length ? i : viewerList.length > 0 ? viewerList.length - 1 : null,
    );
  }, [viewerList.length]);

  useFollowOpenPhoto(lightboxIdx, setLightboxIdx, viewerList);

  // Saving an edit writes a copy and reloads the timeline, which moves the photos after it along
  // by one. Once the new timeline is in, the viewer goes to the copy, or back to the photo it
  // showed when this list does not have the copy, never to the photo now at its old position.
  // Before the paint, so the photo that slid into place is never shown.
  const editFocus = useRef<{ copy?: string; from: string; items: TimelineItem[] } | null>(null);
  function handleEdited(copy?: string) {
    const from = lightboxIdx !== null ? viewerList[lightboxIdx]?.uid : undefined;
    if (from) editFocus.current = { copy, from, items: allItems };
    bumpReload();
  }
  useLayoutEffect(() => {
    const focus = editFocus.current;
    if (!focus || focus.items === allItems) return;
    editFocus.current = null;
    if (lightboxIdx === null) return;
    const at = focus.copy ? viewerList.findIndex((f) => f.uid === focus.copy) : -1;
    const back = viewerList.findIndex((f) => f.uid === focus.from);
    if (at >= 0 || back >= 0) setLightboxIdx(at >= 0 ? at : back);
  }, [allItems, viewerList]);
  // A viewer closed, or moved to another photo, before the new timeline came in stays where it is.
  useLayoutEffect(() => {
    const focus = editFocus.current;
    if (focus && (lightboxIdx === null || viewerList[lightboxIdx]?.uid !== focus.from)) editFocus.current = null;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightboxIdx]);

  const sections = useMemo(() => {
    if (timelineSort.by === "name") return [{ label: "name", items: filtered }];
    const map = new Map<string, { label: string; items: TimelineItem[] }>();
    for (const it of filtered) {
      const k = monthKey(it.captureTime);
      let s = map.get(k);
      if (!s) {
        s = { label: monthYearLabel(it.captureTime), items: [] };
        map.set(k, s);
      }
      s.items.push(it);
    }
    return [...map.values()];
  }, [filtered, timelineSort.by]);
  // The grid draws a deferred copy, so a filter chip answers at once and the grid follows
  // behind it, in work the next click can interrupt. Clearing a filter on a large library
  // brings thousands of tiles back at once, and drawing them in the click itself is what
  // made clearing one stall where setting it did not.
  const shownSections = useDeferredValue(sections);
  const virtualSections = useMemo(() => {
    const base = shownSections.map((s) => ({ key: s.label, items: s.items }));
    return semanticItems.length > 0 ? [...base, { key: t("search.byContent"), items: semanticItems }] : base;
  }, [shownSections, semanticItems, t]);

  // The Hidden page's own selection, on the same scroll area as the timeline's, so a band starts anywhere on it.
  const hiddenSel = useSelection(scrollRef, hiddenTools && lightboxIdx === null, () => setConfirmTrash([...hiddenSel.selected]));
  hiddenSel.order.current = hiddenTools ? hiddenShown.map((p) => p.uid) : [];
  const clearHiddenSel = hiddenSel.clear;
  const pageBandStart = useRef<((e: React.MouseEvent) => void) | null>(null);
  useEffect(() => {
    if (!hiddenTools) clearHiddenSel();
  }, [hiddenTools, clearHiddenSel]);
  // The hidden albums are asked for only once the page is open: no other list carries them.
  const [hiddenAlbums, setHiddenAlbums] = useState<Album[]>([]);
  const hiddenOpen = libraryPage === "hidden" && hiddenAccess !== "locked";
  useEffect(() => {
    if (!hiddenOpen) {
      setHiddenAlbums([]);
      return;
    }
    let live = true;
    void rpc<Album[]>("getAlbums", { includeHidden: true }).then(
      (list) => live && setHiddenAlbums(list.filter((a) => hidden.isAlbum(a.uid))),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [hiddenOpen, hidden]);

  // The timeline photos not already in the open album, for the "Add photos" picker.
  // `albumPhotoUids` is what Albums reported up, so this stays in step with the album.
  const albumCandidates = useMemo(() => {
    const inAlbum = new Set(albumPhotoUids);
    return items.filter((it) => !inAlbum.has(it.uid));
  }, [items, albumPhotoUids]);

  // The photos the collage's add and replace pickers offer: every timeline photo that is not a video.
  const collageCandidates = useMemo(
    () => items.filter((it) => !isVideo(it.tags, cachedMediaType(it.uid))),
    [items],
  );

  // The open album's cover for the masthead, resolved on demand: the list may not have
  // warmed it if the album was reached from the sidebar.
  const heroCoverUids = useMemo(
    () => [albumOpen?.coverUid, sharedAlbumOpen?.coverUid].filter((u): u is string => !!u),
    [albumOpen?.coverUid, sharedAlbumOpen?.coverUid],
  );
  const albumCoverThumbs = useThumbnails(heroCoverUids);

  // The top strip's search also finds albums by name, shown in a row over the photos it
  // finds. Only in the sidebar layout, where that one search stands for the whole library.
  const albumMatches = useMemo(() => {
    const q = fold(stripped(withoutNameTerms(textQuery)));
    if (!q || labelSearching) return [];
    return (warm.albums ?? []).filter((a) => !hidden.isAlbum(a.uid) && fold(a.name ?? "").includes(q)).slice(0, 40);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textQuery, labelSearching, warm.albums, hidden]);
  const albumMatchCovers = useThumbnails(
    useMemo(() => albumMatches.map((a) => a.coverUid).filter((u): u is string => !!u), [albumMatches]),
  );
  const albumsWanted = query.trim() !== "" && warm.albums === null;
  useEffect(() => {
    if (!albumsWanted) return;
    void rpc<Album[]>("getAlbums").then(warm.putAlbums, () => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [albumsWanted]);
  const stripSearch = useRef<HTMLInputElement>(null);
  /**
   * The names the search turns into pills, in the app's language and in English: the
   * categories, the two types, and the people. Videos are the type rather than the category
   * of the same name, as in the filter. A label becomes a pill only through its keyword.
   */
  const searchTerms = useMemo(() => {
    const terms: (SearchTerm & { kind: string; icon: ReactNode; apply: () => void })[] = [];
    for (const c of CATEGORIES) {
      if (c.key === "video") continue;
      const label = t(`category.${c.key}`);
      terms.push({
        key: `cat:${c.key}`,
        label,
        forms: [...new Set([...wordForms(label, lang), ...wordForms(c.label, "en")])],
        kind: t("filter.categories"),
        icon: CATEGORY_ICONS[c.key] ?? <ImageIcon size={17} />,
        apply: () => setCategories((cur) => new Set(cur).add(c.key)),
      });
    }
    const photos = t("filter.mediaPhotos");
    terms.push({
      key: "type:photo",
      label: photos,
      forms: [...new Set([...wordForms(photos, lang), "photos", "photo", "pictures", "picture", "images", "image"])],
      kind: t("filter.type"),
      icon: <ImageIcon size={17} />,
      apply: () => setMediaType("photo"),
    });
    const videos = t("filter.videos");
    terms.push({
      key: "type:video",
      label: videos,
      forms: [...new Set([...wordForms(videos, lang), "videos", "video", "movies", "movie"])],
      kind: t("filter.type"),
      icon: <PlayArrowIcon size={17} />,
      apply: () => setMediaType("video"),
    });
    for (const entry of peopleEntries) {
      terms.push({
        key: `people:${entry.name}`,
        label: entry.name,
        forms: [foldPhrase(entry.name)],
        kind: t("library.people"),
        icon: <FaceIcon size={17} />,
        apply: () =>
          setNamePins((pins) =>
            pins.some((p) => p.name === entry.name) ? pins : [...pins, { name: entry.name, uids: new Set(entry.uids) }],
          ),
      });
    }
    return terms;
  }, [t, lang, peopleEntries]);
  /** Picks a term: its pill goes in, and the words that named it leave the text. */
  const pickTerm = (term: (typeof searchTerms)[number], rest: string) => {
    term.apply();
    const datePart = dateQ ? query.trim().slice(dateQ.rest.length).trim() : "";
    setQuery([rest, datePart].filter(Boolean).join(" "));
  };
  // A whole name at the end of the text becomes its pill once the typing pauses, as on Android.
  // Only the words outside quotes count, and none while the label keyword is typed.
  const pillReadable = labelTyping ? "" : pillText(textQuery);
  useEffect(() => {
    const found = termAtEnd(pillReadable, searchTerms);
    if (!found || !pillsByItself(found.term.key, themeSlug)) return;
    const rest = restAfterPill(textQuery, pillReadable, found.rest);
    const id = window.setTimeout(() => pickTerm(found.term as (typeof searchTerms)[number], rest), DATE_PILL_MS);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [textQuery, pillReadable, searchTerms, themeSlug]);
  /** Empties the search: the text and the pills it made. A picked label is a filter and stays
   *  until its own pill is removed. */
  const clearSearch = () => {
    setQuery("");
    setDatePin(null);
    setNamePins([]);
    setNamePillTexts([]);
    setCategories(new Set());
    setMediaType("all");
  };
  const searchSuggestions: SearchSuggestion[] = termsStartedAtEnd(pillReadable, searchTerms).map(({ term, rest }) => {
    const full = term as (typeof searchTerms)[number];
    const left = restAfterPill(textQuery, pillReadable, rest);
    return { key: full.key, label: full.label, kind: full.kind, icon: full.icon, onPick: () => pickTerm(full, left) };
  });
  /** What narrows the photos besides the text, shown in the strip's search: the date a
   *  pause turned into a pill, the type, the categories. */
  const searchPills: SearchPill[] = [
    ...(datePin
      ? [{ key: "date", label: dateLabel(datePin, lang), icon: <CalendarIcon size={15} />, onRemove: () => setDatePin(null) }]
      : []),
    ...(mediaType !== "all"
      ? [
          {
            key: "type",
            label: t(mediaType === "video" ? "filter.videos" : "filter.mediaPhotos"),
            icon: mediaType === "video" ? <PlayArrowIcon size={15} /> : <ImageIcon size={15} />,
            onRemove: () => setMediaType("all"),
          },
        ]
      : []),
    // The dock layout keeps its rail of category chips, which already shows them.
    ...CATEGORIES.filter((c) => settings.sidebarLayout && categories.has(c.key)).map((c) => ({
      key: `cat:${c.key}`,
      label: t(`category.${c.key}`),
      onRemove: () => toggleCategory(c.key),
    })),
    ...namePins.map((pin) => ({
      key: `people:${pin.name}`,
      label: pin.name,
      icon: <FaceIcon size={15} />,
      onRemove: () => setNamePins((pins) => pins.filter((p) => p !== pin)),
    })),
    ...namePills.pills,
    ...labelSearch.pills,
  ];
  // The clear button empties what the search made; label pills go one by one.
  const searchClearable = query !== "" || searchPills.some((p) => !p.key.startsWith("label:"));
  /** Labels picked in the filter panel; a new one takes the typed keyword out of the text. */
  const pickLabelsInPanel = (next: LabelFilter) => {
    if (labelTyping && next.keys.some((k) => !labelFilter.keys.includes(k))) setQuery(labelTyping.rest);
    setLabelFilter(next);
  };
  /** The strip's search reaches the whole library, so a query takes the page to its results. */
  const onGlobalQuery = (q: string) => {
    setQuery(q);
    if (q.trim() && view !== "myfiles" && (view !== "photos" || uidFilter || uploadOpen)) goToView("photos");
  };
  // Ctrl + F goes to that search, as it does in the system's own Photos app.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
        e.preventDefault();
        stripSearch.current?.focus();
        stripSearch.current?.select();
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // The masthead is a sticky header (see .g-albumhero): it pins to the top of the scroll
  // so the album's cover, title and actions stay in view while the photos scroll under it.

  /** Drop a trashed photo from the grid and keep the lightbox on a valid item. */
  function handleTrashed(uid: string) {
    setItems((prev) => prev.filter((it) => it.uid !== uid));
    setLightboxIdx((i) => {
      if (i === null) return null;
      const remaining = viewerList.length - 1;
      if (remaining <= 0) return null;
      return Math.min(i, remaining - 1);
    });
  }

  function handleRenamed(uid: string, name: string) {
    setMeta((m) => ({ ...m, [uid]: { name, mediaType: m[uid]?.mediaType ?? null } }));
  }

  /** The timeline's tags are what the Favorites filter and the grid badge read. */
  function handleFavoriteChanged(uid: string, favorite: boolean) {
    setItems((prev) =>
      prev.map((it) => (it.uid === uid ? { ...it, tags: withFavorite(it.tags, favorite) } : it)),
    );
  }

  /** The timeline's favourites, for the albums' menus and viewer, which list uids alone. */
  const favoriteUids = useMemo(
    () => new Set(items.filter((it) => it.tags?.includes(TAG.Favorite)).map((it) => it.uid)),
    [items],
  );

  /**
   * Favourites the selection, for the right-click menu. The hearts flip now and
   * the ones the server refuses flip back, so the grid never keeps a heart Proton
   * does not have.
   */
  async function favoriteSelected(favorite: boolean, acting: Acting = "selection") {
    const uids = uidsOf(acting);
    if (uids.length === 0) return;
    uids.forEach((u) => handleFavoriteChanged(u, favorite));
    try {
      const results = await rpc<{ uid: string; ok: boolean }[]>("setFavorite", { uids, favorite });
      const failed = results.filter((r) => !r.ok);
      failed.forEach((r) => handleFavoriteChanged(r.uid, !favorite));
      if (failed.length > 0) setToast(t("viewer.favoriteFailed"));
    } catch (e) {
      uids.forEach((u) => handleFavoriteChanged(u, !favorite));
      setToast(String(e));
    }
  }

  /**
   * One photo's name, which the dialogs below need and the grid does not have:
   * the timeline carries uids and tags only, and the search index is the one
   * thing that ever asks for names, so on an unsearched library it has to be
   * fetched. Null means there is no name to show, and any failure has already
   * been reported by the time it returns.
   */
  async function photoName(uid: string): Promise<string | null> {
    const known = meta[uid]?.name;
    if (known !== undefined) return known;
    try {
      const [m] = await rpc<{ uid: string; name: string; mediaType: string | null }[]>(
        "getMetadata",
        { uids: [uid] },
      );
      if (!m) return null;
      setMeta((prev) => ({ ...prev, [m.uid]: { name: m.name, mediaType: m.mediaType } }));
      return m.name;
    } catch (e) {
      setToast(String(e));
      return null;
    }
  }

  /** Opens the rename box, which is why the name is fetched: it never opens empty. */
  async function openRenamePhoto(uid: string) {
    const name = await photoName(uid);
    if (name !== null) setRenamingPhoto({ uid, name });
  }

  /**
   * Opens the share dialog. The name is only the subtitle there, so a photo
   * whose name could not be read is still shareable rather than unreachable.
   */
  async function openSharePhoto(uid: string) {
    setSharingPhoto({ uid, name: (await photoName(uid)) ?? "" });
  }

  async function renamePhoto(name: string) {
    const target = renamingPhoto;
    if (!target) return;
    setRenameBusy(true);
    try {
      const res = await rpc<{ uid: string; name: string }>("renamePhoto", {
        uid: target.uid,
        name,
      });
      handleRenamed(res.uid, res.name);
    } catch (e) {
      setToast(String(e));
    } finally {
      setRenameBusy(false);
      setRenamingPhoto(null);
    }
  }

  /** A right-click on a photo outside the selection acts on that photo alone; the selection stays. */
  function onCellContext(uid: string, e: React.MouseEvent) {
    setPhotoMenu({ ...menuPoint(e, (e.currentTarget as HTMLElement | null)?.getBoundingClientRect()), target: uid });
  }

  // The SDK offers no prefetch, so we warm the neighbours ourselves. The sidecar
  // serves repeats from its encrypted on-disk cache, so this is cheap. It waits for
  // the open photo's own preview to resolve first, so the warm never competes with
  // the one the user is actually waiting for on the single channel.
  useEffect(() => {
    if (lightboxIdx === null) return;
    const current = viewerList[lightboxIdx];
    if (!current) return;
    const uids: string[] = [];
    for (let d = 1; d <= PREFETCH_RADIUS; d++) {
      const next = viewerList[lightboxIdx + d];
      const prev = viewerList[lightboxIdx - d];
      if (next) uids.push(next.uid);
      if (prev) uids.push(prev.uid);
    }
    return prefetchAfter(current.uid, uids);
  }, [lightboxIdx, viewerList]);

  /**
   * Moves the selection to the trash. Only what actually went leaves the grid,
   * and the count says so: a photo the server kept is still there, and saying
   * nothing about it would leave the grid disagreeing with the trash.
   */
  async function trashSelected(acting: Acting) {
    const uids = uidsOf(acting);
    if (uids.length === 0) return;
    setError("");
    try {
      const results = await rpc<{ uid: string; ok: boolean }[]>("trashPhotos", { uids });
      const gone = new Set(results.filter((r) => r.ok).map((r) => r.uid));
      gone.forEach(dropPreview);
      setItems((prev) => prev.filter((it) => !gone.has(it.uid)));
      settle(acting);
      const failed = results.length - gone.size;
      setToast(
        failed > 0
          ? t("trash.movedPartial", { ok: gone.size, failed })
          : tn("trash.moved", gone.size),
      );
    } catch (e) {
      setError(String(e));
    }
  }

  /**
   * Destroys what the Trash view listed when Empty trash was pressed, then follows Proton until
   * those are gone. Whatever was trashed since, on another device, stays for the user to see first.
   */
  async function emptyTrash(listed: string[]) {
    emptyingListed.current = listed;
    setEmptying({ stage: "asking", left: null });
    try {
      const results = await rpc<{ uid: string; ok: boolean }[]>("emptyTrash", { uids: listed });
      const gone = results.filter((r) => r.ok).map((r) => r.uid);
      gone.forEach(dropPreview);
      emptied.current = { gone, failed: results.length - gone.length };
      setEmptying({ stage: "server", left: null });
    } catch (e) {
      setEmptying(null);
      setToast(String(e));
    }
  }

  // While the request runs, the listed items still in the trash are counted (listed, not read)
  // every few seconds, so the count goes down as they go.
  const emptyingAsking = emptying?.stage === "asking";
  useEffect(() => {
    if (!emptyingAsking) return;
    const uids = emptyingListed.current;
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async () => {
      const r = await rpc<{ count: number }>("trashCount", { uids }).catch(() => null);
      if (!live) return;
      if (r) setEmptying((e) => (e?.stage === "asking" ? { ...e, left: r.count } : e));
      timer = setTimeout(() => void tick(), 4000);
    };
    timer = setTimeout(() => void tick(), 4000);
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
  }, [emptyingAsking]);

  // Proton may go on deleting after it answered: the destroyed items still in the trash are
  // counted (listed, not read) every few seconds until none is left, for five minutes at most.
  // Only the Trash view is read again, once at the end.
  const emptyingServer = emptying?.stage === "server";
  const tRef = useRef(t);
  tRef.current = t;
  const tnRef = useRef(tn);
  tnRef.current = tn;
  useEffect(() => {
    if (!emptyingServer) return;
    let live = true;
    const since = Date.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const { gone, failed } = emptied.current;
    const tick = async () => {
      const r = gone.length > 0 ? await rpc<{ count: number }>("trashCount", { uids: gone }).catch(() => null) : { count: 0 };
      if (!live) return;
      if (r?.count === 0) {
        live = false;
        setEmptying(null);
        // The Trash view may not be open: what it keeps for next time loses them too.
        const destroyed = new Set(gone);
        warm.putTrash((warm.trash ?? []).filter((row) => !destroyed.has(row.uid)));
        warm.putTrashFiles((warm.trashFiles ?? []).filter((row) => !destroyed.has(row.uid)));
        setTrashReload((n) => n + 1);
        setToast(
          failed > 0
            ? tRef.current("trash.partial", { ok: gone.length, failed })
            : tnRef.current("trash.deleted", gone.length),
        );
        return;
      }
      if (r) setEmptying((e) => (e ? { ...e, left: r.count } : e));
      if (Date.now() - since > 5 * 60_000) {
        live = false;
        setEmptying(null);
        // Part gone, part not: every view reads afresh, the trash's kept copy included.
        bumpReload();
        setToast(tRef.current("trash.emptyingLater"));
        return;
      }
      timer = setTimeout(() => void tick(), 4000);
    };
    void tick();
    return () => {
      live = false;
      if (timer) clearTimeout(timer);
    };
    // `warm` and `bumpReload` are read as they stand when the emptying ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [emptyingServer]);
  /** The trash's count as shown: what the filter shows, or what Proton still holds while it empties. */
  const shownTrashCount = emptying?.left ?? trashShown;
  const emptyingLine = emptying && (
    <span className="g-emptying" aria-live="polite">
      <SpinnerIcon size={14} />
      {emptying.left
        ? t("trash.emptyingLeft", { count: emptying.left })
        : t("trash.emptying")}
    </span>
  );

  /**
   * Puts the selected photos in an album. The whole selection goes down in one
   * call: the SDK batches it to the server's ten-link cap itself, counting the
   * related parts a photo brings with it.
   */
  async function addSelectedToAlbum(albumUid: string, acting: Acting) {
    const uids = uidsOf(acting);
    if (uids.length === 0) return;
    setAlbumBusy(true);
    try {
      const results = await rpc<{ uid: string; ok: boolean; already?: boolean }[]>("addPhotosToAlbum", {
        albumUid,
        uids,
      });
      const added = results.filter((r) => r.ok).length;
      setToast(albumAddMessage(results, t, tn));
      setPickAlbum(null);
      settle(acting);
      // The album now owns them, which the timeline hides if asked to.
      if (added > 0) bumpReload();
    } catch (e) {
      setToast(String(e));
      setPickAlbum(null);
    } finally {
      setAlbumBusy(false);
    }
  }

  async function createAlbum(name: string) {
    setAlbumBusy(true);
    try {
      const album = await rpc<Album>("createAlbum", { name });
      setAlbumCreating(false);
      setView("albums");
      setAlbumOpen(album);
      bumpReload();
      if (uploadIntoCreated.current) {
        uploadIntoCreated.current = false;
        void uploadIntoAlbum(album);
      }
    } catch (e) {
      setToast(String(e));
      setAlbumCreating(false);
    } finally {
      setAlbumBusy(false);
    }
  }

  async function renameAlbum(name: string) {
    const target = albumTarget;
    if (!target) return;
    setAlbumBusy(true);
    try {
      const res = await rpc<{ uid: string; name: string }>("renameAlbum", {
        uid: target.uid,
        name,
      });
      // The header follows only when the album it is showing is the one renamed;
      // renaming another from the list must not disturb it.
      setAlbumOpen((o) => (o?.uid === target.uid ? { ...o, name: res.name } : o));
      setAlbumRenaming(false);
      bumpReload();
    } catch (e) {
      setToast(String(e));
      setAlbumRenaming(false);
    } finally {
      setAlbumBusy(false);
    }
  }

  /**
   * Deletes the album the header or the list picked out. Asked plainly first,
   * with neither option: the server refuses if photos live only in there, and
   * that refusal is the one chance to ask before they are gone. Answering it is
   * `AlbumPhotoLossDialog`'s job.
   */
  async function deleteAlbum(options: { force?: boolean; saveToTimeline?: boolean } = {}) {
    const target = albumTarget;
    if (!target) return;
    setAlbumBusy(true);
    try {
      const res = await rpc<{ status: string; count?: number }>("deleteAlbum", {
        uid: target.uid,
        ...options,
      });
      if (res.status === "photosNotInTimeline") {
        setAlbumStranded(res.count ?? 0);
        return;
      }
      setAlbumStranded(null);
      // Closing the album only makes sense when it is the one that just went.
      setAlbumOpen((o) => (o?.uid === target.uid ? null : o));
      setToast(t("albums.deleted"));
      void hidden.reload();
      bumpReload();
    } catch (e) {
      setAlbumStranded(null);
      setToast(String(e));
    } finally {
      setAlbumBusy(false);
    }
  }

  // "Download" = fill the selected photos into the Proton Photos folder with the
  // Explorer mount on (their placeholders hydrate in place, ending as a green check),
  // or save the originals into a folder the user picks with it off. `downloadPhotos`
  // picks the mode.
  async function downloadSelected(acting: Acting = "selection") {
    const all = uidsOf(acting);
    if (all.length === 0) return;
    // Skip photos already downloaded; re-selecting one of those is a no-op. Nothing is
    // downloaded with the mount off, so there the whole selection goes.
    const uids = all.filter((u) => !localUids.has(u));
    if (uids.length === 0) {
      setToast(t("download.alreadyDownloaded"));
      settle(acting);
      return;
    }
    try {
      const result = await downloadPhotos(uids, {
        onStart: () => setDownloading(true),
        onProgress: setSaveProgress,
      });
      if (result.mode === "cancelled") return;
      settle(acting);
      const message = downloadMessage(result);
      if (message) setToast(message.n === undefined ? t(message.key, message.vars) : tn(message.key, message.n));
    } catch (e) {
      setToast(String(e));
    } finally {
      setDownloading(false);
      setSaveProgress(null);
    }
  }

  // Download an album straight from the list or the sidebar, without opening it: its
  // photo uids are not loaded, so they are fetched first, then handed to the same
  // download the rest of the app uses.
  async function downloadAlbumFromList(album: Album) {
    try {
      const rows = await rpc<{ uid: string }[]>("getAlbumPhotos", { uid: album.uid });
      const uids = rows.map((r) => r.uid).filter((u) => !localUids.has(u));
      if (uids.length === 0) {
        setToast(t("download.alreadyDownloaded"));
        return;
      }
      const result = await downloadPhotos(uids, {
        onStart: () => setDownloading(true),
        onProgress: setSaveProgress,
      });
      if (result.mode === "cancelled") return;
      const message = downloadMessage(result);
      if (message) setToast(message.n === undefined ? t(message.key, message.vars) : tn(message.key, message.n));
    } catch (e) {
      setToast(String(e));
    } finally {
      setDownloading(false);
      setSaveProgress(null);
    }
  }

  // Download the whole open album, for the album top bar. Mirrors downloadSelected
  // over every photo the album holds (lifted up from Albums), minus the local ones.
  async function downloadAlbumAll(albumUids: string[] = albumPhotoUids) {
    const uids = albumUids.filter((u) => !localUids.has(u));
    if (uids.length === 0) {
      setToast(t("download.alreadyDownloaded"));
      return;
    }
    try {
      const result = await downloadPhotos(uids, {
        onStart: () => setDownloading(true),
        onProgress: setSaveProgress,
      });
      if (result.mode === "cancelled") return;
      const message = downloadMessage(result);
      if (message) setToast(message.n === undefined ? t(message.key, message.vars) : tn(message.key, message.n));
    } catch (e) {
      setToast(String(e));
    } finally {
      setDownloading(false);
      setSaveProgress(null);
    }
  }

  // Add timeline photos to the open album, from the "Add photos" picker. Mirrors
  // addSelectedToAlbum, but over the picker's chosen uids and against the open album.
  async function addPhotosToOpenAlbum(uids: string[]) {
    if (!albumOpen || uids.length === 0) return;
    setAlbumBusy(true);
    try {
      const results = await rpc<{ uid: string; ok: boolean; already?: boolean }[]>("addPhotosToAlbum", {
        albumUid: albumOpen.uid,
        uids,
      });
      const added = results.filter((r) => r.ok).length;
      setToast(albumAddMessage(results, t, tn));
      setAddPhotosOpen(false);
      if (added > 0) bumpReload();
    } catch (e) {
      setToast(String(e));
      setAddPhotosOpen(false);
    } finally {
      setAlbumBusy(false);
    }
  }

  // Remove the local copy of the selected photos (dehydrate back to cloud-only).
  // Reports the photos the host actually freed, not the ones asked for.
  async function freeUpSelected() {
    const uids = [...selected].filter((u) => localUids.has(u));
    if (uids.length === 0) {
      setToast(t("download.notDownloaded"));
      sel.clear();
      return;
    }
    try {
      const freed = await invoke<number>("free_up_selected", { uids });
      sel.clear();
      setToast(freed === 0 ? t("download.freedUpNone") : tn("download.freedUp", freed));
    } catch (e) {
      setToast(String(e));
    }
  }

  // Keep the selection inside the app, encrypted, so it opens with no connection.
  // Nothing is written to the Proton Photos folder: that is Download's job, above.
  async function offlineAddSelected(acting: Acting = "selection") {
    const uids = uidsOf(acting).filter((u) => !offlineUids.has(u));
    if (uids.length === 0) {
      setToast(t("offline.alreadyOffline"));
      settle(acting);
      return;
    }
    try {
      const added = await pinOffline(uids);
      settle(acting);
      setToast(tn("offline.added", added));
    } catch (e) {
      setToast(String(e));
    }
  }

  /** Drop the app's own copies and reclaim the space they held. */
  async function offlineRemoveSelected(acting: Acting = "selection") {
    const uids = uidsOf(acting).filter((u) => offlineUids.has(u));
    if (uids.length === 0) {
      setToast(t("offline.noneOffline"));
      settle(acting);
      return;
    }
    try {
      const removed = await unpinOffline(uids);
      settle(acting);
      setToast(tn("offline.removed", removed));
    } catch (e) {
      setToast(String(e));
    }
  }

  // Only while the timeline is the view on screen: Albums and the trash keep their own.
  // Memoised, so a render that leaves the list as it was does not map the library again.
  const shownOrder = useMemo(() => (view === "photos" ? shown.map((f) => f.uid) : []), [view, shown]);
  sel.order.current = shownOrder;

  /**
   * A click on a tile: ignore the one a drag emits, otherwise select or open. Shift or
   * Ctrl selects even with nothing selected yet, as in File Explorer.
   */
  function onCellClick(uid: string, e?: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }) {
    if (sel.wasDragging()) return;
    if (selected.size > 0 || e?.shiftKey || e?.ctrlKey || e?.metaKey) sel.toggle(uid, e);
    else setLightboxIdx(shown.findIndex((f) => f.uid === uid));
  }

  // A wheel notch is one step, but a touchpad pinch sends a stream of small deltas that
  // stepped the zoom on every one of them. They are added up, and a step waits for a whole
  // notch's worth and for the last step's glide to be under way.
  const wheelZoom = useRef({ sum: 0, at: 0 });
  function onWheel(e: WheelEvent) {
    if (!e.ctrlKey) return;
    // The map zooms itself under the wheel.
    if (view === "albums" && libraryPage === "map") return;
    e.preventDefault();
    const acc = wheelZoom.current;
    acc.sum += e.deltaY;
    const now = performance.now();
    if (Math.abs(acc.sum) < WHEEL_STEP || now - acc.at < WHEEL_STEP_MS) return;
    const out = acc.sum > 0;
    acc.sum = 0;
    acc.at = now;
    // The album list zooms its own cards; the timeline and an open album share the photo zoom.
    if (view === "albums" && !albumOpen) {
      setAlbumZoom(out ? albumZoom - 1 : albumZoom + 1);
    } else {
      setZoom(out ? zoom - 1 : zoom + 1);
    }
  }

  const cellSize = CELL_SIZES[zoom];
  const albumCellSize = ALBUM_SIZES[albumZoom];

  // The open album's masthead is a sticky header that compresses as the grid scrolls: the
  // cover shrinks, the date/count fades and the title tightens, so it stays a thin bar
  // rather than vanishing. It loses one pixel of height for each pixel scrolled, and the
  // spacer after it gains that pixel back, so the grid below never moves. When the grid
  // moved with it, the browser's scroll anchoring corrected the scroll, which moved the
  // masthead again: the stutter while scrolling.
  const heroRef = useRef<HTMLElement>(null);
  const heroSpacerRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const scroller = scrollRef.current;
    const hero = heroRef.current;
    const spacer = heroSpacerRef.current;
    const heroShown = (view === "albums" && albumOpen) || (view === "shared" && sharedAlbumOpen);
    if (!heroShown || !scroller || !hero || !spacer) return;
    const COLLAPSED = 96;
    let full = 0;
    const measure = () => {
      hero.style.height = "";
      hero.style.setProperty("--c", "0");
      full = hero.offsetHeight;
    };
    const apply = () => {
      const height = Math.max(full - scroller.scrollTop, Math.min(COLLAPSED, full));
      const c = full > COLLAPSED ? (full - height) / (full - COLLAPSED) : 0;
      hero.style.height = `${height}px`;
      hero.style.setProperty("--c", c.toFixed(4));
      spacer.style.height = `${full - height}px`;
    };
    let frame = 0;
    const onScroll = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(apply);
    };
    const onResize = () => {
      measure();
      apply();
    };
    onResize();
    scroller.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onResize);
    return () => {
      cancelAnimationFrame(frame);
      scroller.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onResize);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, albumOpen, sharedAlbumOpen]);


  // The opt-in left-navigation layout. When on, the bottom dock and the top-bar
  // avatar step aside: both move into the sidebar.
  const sidebar = settings.sidebarLayout;

  // What the sidebar's upload button announces: the live transfer/index/sync readout,
  // surfaced where it is easy to notice. An upload outranks a
  // download, which outranks the search index, which outranks a background sync.
  const downloadCount =
    saveProgress && saveProgress.total > 0 ? `${saveProgress.done}/${saveProgress.total}` : "";
  // What a "syncing" is, said where it shows: the folder's own work first, then the
  // library's first read. The folder's quiet checks name nothing, so they show nothing.
  const syncInfo: SyncInfo | null = mountActivity
    ? describeMount(mountActivity, t)
    : loading
      ? { title: t("sync.library"), why: t("sync.libraryWhy"), done: 0, total: 0 }
      : null;

  const activity: Activity | null = offline
    ? { kind: "sync", label: t("offlineMode.label"), why: t("offlineMode.why") }
    : uploads.running
    ? {
        kind: "upload",
        label: uploads.progressLabel
          ? `${t(uploads.albumStep ? "avatar.addingToAlbum" : "avatar.uploading")} ${uploads.progressLabel}`
          : t("avatar.uploading"),
      }
    : downloading
      ? {
          kind: "download",
          label: downloadCount
            ? `${t("sidebar.downloading")} ${downloadCount}`
            : t("sidebar.downloading"),
        }
      : indexing
        ? { kind: "index" }
        : syncInfo
          ? { kind: "sync", label: syncInfo.title, why: syncInfo.why }
          : null;

  const current = lightboxIdx !== null ? viewerList[lightboxIdx] : null;
  const currentHidden = !!current && hidden.isPhoto(current.uid);
  const showLabels = settings.driveLabels && offeredFor(currentHidden, "labels");
  const showFaces = settings.localFaces && offeredFor(currentHidden, "faces");

  // Rename and delete are the album header's own actions, pointed at whichever
  // album the click picked out rather than at a second copy of them.
  const albumActions: MenuAction[] = albumMenu
    ? menuOf<MenuAction>([
        [
          {
            key: "rename",
            label: t("albums.rename"),
            icon: <PencilIcon />,
            onSelect: () => {
              setAlbumTarget(albumMenu.target);
              setAlbumRenaming(true);
            },
          },
        ],
        [
          { key: "share", label: t("albums.share"), icon: <ShareIcon />, onSelect: () => setAlbumShareTarget(albumMenu.target) },
          { key: "download", label: t("selection.download"), icon: <DownloadIcon />, onSelect: () => void downloadAlbumFromList(albumMenu.target) },
        ],
        [{ key: "hide", label: t("hidden.hideAlbum"), icon: <VisibilityOffIcon />, onSelect: () => setConfirmHideAlbum(albumMenu.target) }],
        [
          {
            key: "delete",
            label: t("albums.delete"),
            icon: <TrashIcon />,
            danger: true,
            onSelect: () => {
              setAlbumTarget(albumMenu.target);
              setAlbumConfirmDelete(true);
            },
          },
        ],
      ])
    : [];

  // The right-clicked photo settles what the heart says; the action then applies to the menu's target.
  const photoFavorite = !!photoMenu &&
    !!allItems.find((it) => it.uid === photoMenu.target)?.tags?.includes(TAG.Favorite);
  // Same rule for the offline copy: the photo under the cursor decides which way the
  // one entry points, so the menu never offers both at once.
  const photoOffline = !!photoMenu && offlineUids.has(photoMenu.target);
  // The selection bar follows the same rule, over the whole selection: taking the
  // copies back is only offered once there is nothing left in it to keep. Offering
  // both at once read as a contradiction, and cost the row a button it needed.
  const allSelectedOffline = useMemo(
    () => selected.size > 0 && [...selected].every((u) => offlineUids.has(u)),
    [selected, offlineUids],
  );
  // A GIF is made of one video: offered when the selection is exactly that.
  const oneVideoOf = (uids: string[]) => {
    if (uids.length !== 1) return null;
    const item = items.find((it) => it.uid === uids[0]);
    return item && isVideo(item.tags, cachedMediaType(uids[0])) ? uids[0] : null;
  };
  const oneVideo = useMemo(() => oneVideoOf([...selected]), [selected, items]);
  const selectedVideoCount = useMemo(
    () =>
      items.filter((it) => selected.has(it.uid) && isVideo(it.tags, cachedMediaType(it.uid))).length,
    [selected, items],
  );
  // A collage takes the selection's photos, two to nine of them; its videos are left out.
  const collageOf = (uids: string[]) =>
    collageSelection(uids, (u) => {
      const it = items.find((x) => x.uid === u);
      return !!it && !isVideo(it.tags, cachedMediaType(it.uid));
    });
  const collageUids = useMemo(() => collageOf([...selected]), [selected, items]);
  const photoTarget = photoMenu ? contextTarget(selected, photoMenu.target) : null;
  const acting: Acting = !photoTarget || photoTarget.fromSelection ? "selection" : photoTarget.uids;
  const targetVideo = photoTarget ? oneVideoOf(photoTarget.uids) : null;
  const targetCollage = photoTarget ? collageOf(photoTarget.uids) : null;
  const photoActions: MenuAction[] = photoMenu && photoTarget
    ? photoMenuRows<MenuAction>(photoRowsFor<MenuAction>(uidFilter?.back === "hidden", {
        open: photoTarget.uids.length === 1 && {
          key: "open",
          label: t("selection.open"),
          icon: <OpenInNewIcon />,
          onSelect: () => setLightboxIdx(shown.findIndex((f) => f.uid === photoMenu.target)),
        },
        album: { key: "album", label: t("selection.addToAlbum"), icon: <LibraryAddIcon />, onSelect: () => setPickAlbum(acting) },
        labels: settings.driveLabels && { key: "labels", label: t("selection.labels"), icon: <LabelIcon />, onSelect: () => openLabelPicker(acting) },
        favorite: {
          key: "favorite",
          label: photoFavorite ? t("selection.unfavorite") : t("selection.favorite"),
          icon: <HeartIcon filled={photoFavorite} />,
          onSelect: () => void favoriteSelected(!photoFavorite, acting),
        },
        editDate: { key: "editDate", label: t("selection.editDate"), icon: <CalendarIcon />, onSelect: () => openDateEdit(photoTarget.uids) },
        editPlace: { key: "editPlace", label: t("selection.editPlace"), icon: <PlaceIcon />, onSelect: () => openPlaceEdit(photoTarget.uids) },
        editText: { key: "editText", label: t("metaEdit.menuText"), icon: <TextIcon />, onSelect: () => openMetaEdit(photoTarget.uids, "text") },
        stripMeta: { key: "stripMeta", label: t("metaEdit.menuStrip"), icon: <PrivacyTipIcon />, onSelect: () => openMetaEdit(photoTarget.uids, "strip") },
        // Renaming and sharing both name one node, so neither is offered while
        // a selection stands: there would be no saying which one they meant.
        rename: photoTarget.uids.length === 1 && {
          key: "rename",
          label: t("selection.rename"),
          icon: <PencilIcon />,
          onSelect: () => void openRenamePhoto(photoMenu.target),
        },
        compress: { key: "compress", label: t("selection.compress"), icon: <CompressIcon />, onSelect: () => setCompressAsk(photoTarget.uids) },
        makeGif: !!targetVideo && { key: "makeGif", label: t("selection.makeGif"), icon: <GifIcon />, onSelect: () => setGifFor(targetVideo) },
        makeCollage: !!targetCollage && {
          key: "makeCollage",
          label: t("selection.makeCollage"),
          icon: <CollageIcon />,
          onSelect: () => setCollageFor(targetCollage),
        },
        share: photoTarget.uids.length === 1 && {
          key: "share",
          label: t("selection.share"),
          icon: <ShareIcon />,
          onSelect: () => void openSharePhoto(photoMenu.target),
        },
        offline: {
          key: "offline",
          label: photoOffline ? t("selection.offlineRemove") : t("selection.offlineAdd"),
          icon: <OfflinePinIcon />,
          onSelect: () => void runSelection(() => (photoOffline ? offlineRemoveSelected(acting) : offlineAddSelected(acting))),
        },
        download: { key: "download", label: t("selection.download"), icon: <DownloadIcon />, onSelect: () => void runSelection(() => downloadSelected(acting)) },
        downloadZip: {
          key: "downloadZip",
          label: t("selection.downloadZip"),
          icon: <ZipIcon />,
          onSelect: () => zip.start(uidsOf(acting), () => settle(acting)),
        },
        reveal: photoTarget.uids.length === 1 &&
          localUids.has(photoMenu.target) && {
            key: "reveal",
            label: t("selection.showInFolder"),
            icon: <FolderOpenIcon />,
            onSelect: () => void invoke("reveal_photo", { uid: photoMenu.target }).catch((e) => setToast(String(e))),
          },
        unhide: uidFilter?.back === "hidden" && {
          key: "unhide",
          label: t("selection.unhide"),
          icon: <VisibilityIcon />,
          onSelect: () =>
            void runSelection(async () => {
              await hidePhotos(photoTarget.uids, false);
              settle(acting);
            }),
        },
        hide: uidFilter?.back !== "hidden" && {
          key: "hide",
          label: t("selection.hide"),
          icon: <VisibilityOffIcon />,
          onSelect: () => setConfirmHide(photoTarget.uids),
        },
        trash: { key: "trash", label: t("selection.trash"), icon: <TrashIcon />, danger: true, onSelect: () => setConfirmTrash(acting) },
      }))
    : [];

  const backgroundRows: Record<BackgroundItem, MenuAction> = {
    uploadFiles: { key: "uploadFiles", label: t("upload.files"), icon: <FileIcon size={17} />, onSelect: () => void pickAndUpload(false) },
    uploadFolder: { key: "uploadFolder", label: t("upload.folder"), icon: <FolderIcon size={17} />, onSelect: () => void pickAndUpload(true) },
    newAlbum: { key: "newAlbum", label: t("albums.newAlbum"), icon: <LibraryAddIcon />, onSelect: () => setAlbumCreating(true) },
    uploadFolderAsAlbum: {
      key: "uploadFolderAsAlbum",
      label: t("upload.folderAsAlbum"),
      icon: <FolderIcon size={17} />,
      onSelect: () => void pickAndUpload(true),
    },
    uploadIntoNewAlbum: {
      key: "uploadIntoNewAlbum",
      label: t("upload.filesIntoNewAlbum"),
      icon: <FileIcon size={17} />,
      onSelect: () => {
        uploadIntoCreated.current = true;
        setAlbumCreating(true);
      },
    },
    addFromLibrary: { key: "addFromLibrary", label: t("albums.addFromLibrary"), icon: <LibraryAddIcon />, onSelect: () => setAddPhotosOpen(true) },
    addFromComputer: {
      key: "addFromComputer",
      label: t("albums.addFromComputer"),
      icon: <UploadArrowIcon />,
      onSelect: () => albumOpen && void uploadIntoAlbum(albumOpen),
    },
    reload: { key: "reload", label: t("menu.reload"), icon: <RefreshIcon />, onSelect: () => window.dispatchEvent(new Event("pfp-refresh")) },
  };
  const backgroundActions: MenuAction[] = menuOf<MenuAction>(
    backgroundMenuItems({
      view,
      filtered: !!uidFilter,
      albumOpen: !!albumOpen,
      arranging: photoArranging || albumArranging,
      libraryPage,
      overPage: uploadOpen || settingsOpen,
    }).map((group) => group.map((item) => backgroundRows[item])),
  );

  return (
    <div className={`gallery${sidebar ? " has-sidebar" : ""}`}>
      {sidebar && (
        <TopStrip
          ref={stripSearch}
          query={query}
          onQuery={onGlobalQuery}
          pills={searchPills}
          onClearAll={clearSearch}
          suggestions={view === "myfiles" ? [] : searchSuggestions}
          labelChips={labelSearch.chips}
          clearable={searchClearable}
          dropdown={myFilesDropdown}
          activity={activity}
          dragging={uploads.dragging}
          onUpload={stripUpload}
          onSettings={() => openSettings()}
        />
      )}
      <div className="g-frame">
      {sidebar && (
        <Sidebar
          sections={sidebarSections}
          bottom={sidebarBottom}
          onSettings={() => openSettings()}
          onSignOut={onSignOut}
          collapsed={settings.sidebarCollapsed}
          onToggleCollapsed={() =>
            updateSettings({ ...settings, sidebarCollapsed: !settings.sidebarCollapsed })
          }
          account={account}
          email={email}
        />
      )}
      <div className={`g-main${sidebar && view === "albums" && libraryPage === "map" ? " map-full" : ""}`}>
      {view !== "myfiles" && view !== "computers" && (
      <div className="g-topbar">
        {view === "photos" && uidFilter && sidebar && uidFilter.back === "albums" && (
          <>
            <div className="g-pagehead">
              <h1 className="g-pagetitle">{uidFilter.name}</h1>
              <span className="g-pagesub">
                {tn("common.photoCount", filtered.length)}
              </span>
            </div>
            <div className="g-spacer" data-tauri-drag-region="" />
          </>
        )}
        {view === "photos" && uidFilter && !(sidebar && uidFilter.back === "albums") && (
          <>
            <button
              className="g-back"
              title={
                uidFilter.back === "people"
                  ? t("library.people")
                  : uidFilter.back === "labels"
                    ? t("library.labels")
                    : uidFilter.back === "map"
                      ? t("library.map")
                      : uidFilter.back === "calendar"
                        ? t("library.calendar")
                      : uidFilter.back === "collection"
                        ? t("library.collection")
                        : uidFilter.back === "duplicates"
                          ? t("duplicates.title")
                          : uidFilter.back === "fixdates"
                            ? t("fixDates.title")
                          : uidFilter.back === "hidden"
                            ? t("hidden.title")
                            : t("nav.albums")
              }
              onClick={() => {
                const back = uidFilter.back;
                goToView("albums");
                if (back !== "albums") setLibraryPage(back);
              }}
            >
              <ChevronLeftIcon />
            </button>
            <span className="g-crumbtitle">{uidFilter.name}</span>
            <span className="g-crumbcount">
              {tn("common.photoCount", filtered.length)}
            </span>
            <div className="g-spacer" data-tauri-drag-region={sidebar ? "" : undefined} />
            {uidFilter.personId && settings.localFaces && (
              <PersonActions
                key={uidFilter.personId}
                name={localEntries.named.some((e) => e.personId === uidFilter.personId) ? uidFilter.name : null}
                names={localEntries.named.filter((e) => e.personId !== uidFilter.personId).map((e) => e.name)}
                others={[...localEntries.named, ...localEntries.unnamed].filter((e) => e.personId !== uidFilter.personId)}
                onMerge={async (other) => {
                  const here = uidFilter.personId!;
                  const hereNamed = localEntries.named.some((e) => e.personId === here);
                  const otherNamed = localEntries.named.some((e) => e.personId === other.personId);
                  // The name stays: a named person takes in an unnamed one, whichever page this is.
                  const [from, into] = hereNamed && !otherNamed ? [other.personId!, here] : [here, other.personId!];
                  await localFaces.act("facePersonMerge", { from, into }, () =>
                    setUidFilter((f) => (f && f.personId !== into ? { ...f, personId: into } : f)),
                  );
                }}
                onRename={async (name) => {
                  await localFaces.act<{ id: string }>(
                    "facePersonRename",
                    { id: uidFilter.personId, name },
                    ({ id }) => setUidFilter((f) => (f && f.personId !== id ? { ...f, personId: id } : f)),
                  );
                }}
                onReject={async () => {
                  await localFaces.act("facePersonReject", { id: uidFilter.personId });
                }}
                onHide={async () => {
                  await localFaces.act("facePersonHide", { id: uidFilter.personId });
                }}
                findOpen={findOpen}
                onFind={
                  localEntries.named.some((e) => e.personId === uidFilter.personId)
                    ? () => setFindOpen((o) => !o)
                    : undefined
                }
              />
            )}
          </>
        )}
        {view === "photos" && !uidFilter && sidebar && (
          <>
            <div className="g-pagehead">
              <h1 className="g-pagetitle">
                {searching
                  ? resultsTitle(
                      [
                        query.trim(),
                        datePin ? dateLabel(datePin, lang) : "",
                        ...namePins.map((p) => p.name),
                        ...namePillTexts,
                        ...labelSearch.pills.map((p) => p.label),
                      ]
                        .filter(Boolean)
                        .join(" "),
                      (q) => t("search.resultsTitle", { query: q }),
                    )
                  : t("nav.photos")}
              </h1>
              <span className="g-pagesub">
                {hidingKnown && !(loading && items.length === 0)
                  ? tn("common.photoCount", shown.length)
                  : " "}
              </span>
            </div>
            <div className="g-spacer" data-tauri-drag-region="" />
            <div className="g-tools">
              <button className="g-tool" onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setToolMenu({ kind: "sort", x: r.right, y: r.bottom + 6 });
              }} title={t("sort.title")}>
                <SortIcon size={18} />
                <ChevronDownIcon size={15} />
              </button>
              <button
                ref={filterToolRef}
                data-filter-trigger
                className={`g-tool${activeFilterCount > 0 || filterOpen ? " on" : ""}`}
                onClick={() => (filterOpen ? closeFilter() : openFilter("filters"))}
                title={t("filter.title")}
                aria-expanded={filterOpen}
              >
                <FilterIcon size={16} />
                {activeFilterCount > 0 && <span className="g-toolbadge">{activeFilterCount}</span>}
                <ChevronDownIcon size={15} />
              </button>
            </div>
          </>
        )}
        {view === "photos" && !uidFilter && !sidebar && (
          <>
            <button
              className={`g-filterpill ${activeFilterCount > 0 ? "active" : ""}`}
              onClick={() => (filterOpen ? closeFilter() : openFilter("filters"))}
              title={t("filter.title")}
            >
              <FilterIcon size={13} />
              <span>{activeFilterCount > 0 ? t("filter.title") : t("photos.all")}</span>
              {activeFilterCount > 0 && <span className="g-filterbadge">{activeFilterCount}</span>}
              <span className="g-filtercount">{filtered.length}</span>
            </button>
            <button
              className="g-tool"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setToolMenu({ kind: "sort", x: r.right, y: r.bottom + 6 });
              }}
              title={t("sort.title")}
            >
              <SortIcon size={18} />
              <ChevronDownIcon size={15} />
            </button>
            <SearchField
              ref={stripSearch}
              className="g-docksearch"
              query={query}
              onQuery={setQuery}
              pills={searchPills}
              onClearAll={clearSearch}
              suggestions={searchSuggestions}
              labelChips={labelSearch.chips}
              clearable={searchClearable}
              onFocusChange={setSearchFocused}
            />
            <div className="g-spacer" />
          </>
        )}
        {/* The album LIST gets the same search field the timeline has (filtering album
            names) plus a sort control, mirrored from the phone app. */}
        {view === "albums" && libraryPage && sidebar && !(libraryPage === "collection" && collectionSection) && (
          <>
            <div className="g-pagehead">
              <h1 className="g-pagetitle">
                {t(
                  libraryPage === "collection"
                    ? "library.collection"
                    : libraryPage === "people"
                      ? "library.people"
                      : libraryPage === "labels"
                        ? "library.labels"
                        : libraryPage === "duplicates"
                          ? "duplicates.title"
                          : libraryPage === "fixdates"
                            ? "fixDates.title"
                          : libraryPage === "hidden"
                            ? "hidden.title"
                            : libraryPage === "calendar"
                              ? "library.calendar"
                              : "library.map",
                )}
              </h1>
              {libraryPage === "hidden" && hiddenAccess !== "locked" && (
                <span className="g-pagesub">{tn("common.photoCount", hiddenShown.length)}</span>
              )}
            </div>
            <div className="g-spacer" data-tauri-drag-region="" />
            {hiddenToolButtons}
            {libraryPage === "calendar" && (
              <div className="g-tools">
                <CalendarLayoutSwitch
                  layout={readCalendarLayout(settings.calendarLayout)}
                  onLayout={(calendarLayout) => updateSettings({ ...settings, calendarLayout })}
                />
              </div>
            )}
          </>
        )}
        {view === "albums" && libraryPage && !(sidebar && !(libraryPage === "collection" && collectionSection)) && (
          <>
            <button
              className="g-back"
              onClick={() =>
                libraryPage === "collection" && collectionSection
                  ? setCollectionSection(null)
                  : setLibraryPage(null)
              }
              title={libraryPage === "collection" && collectionSection ? t("library.collection") : t("albums.backToAlbums")}
            >
              <ChevronLeftIcon />
            </button>
            <span className="g-crumbtitle">
              {libraryPage === "collection"
                ? collectionSection === "onthisday"
                  ? t("library.onThisDay")
                  : collectionSection === "seasons"
                    ? t("library.seasons")
                    : collectionSection === "themes"
                      ? t("library.themes")
                      : t("library.collection")
                : t(
                    libraryPage === "people"
                      ? "library.people"
                      : libraryPage === "labels"
                        ? "library.labels"
                        : libraryPage === "duplicates"
                          ? "duplicates.title"
                          : libraryPage === "fixdates"
                            ? "fixDates.title"
                          : libraryPage === "hidden"
                            ? "hidden.title"
                            : libraryPage === "calendar"
                              ? "library.calendar"
                              : "library.map",
                  )}
            </span>
            {libraryPage === "hidden" && hiddenAccess !== "locked" && (
              <span className="g-crumbcount">{tn("common.photoCount", hiddenShown.length)}</span>
            )}
            <div className="g-spacer" data-tauri-drag-region={sidebar ? "" : undefined} />
            {hiddenToolButtons}
            {libraryPage === "calendar" && (
              <div className="g-tools">
                <CalendarLayoutSwitch
                  layout={readCalendarLayout(settings.calendarLayout)}
                  onLayout={(calendarLayout) => updateSettings({ ...settings, calendarLayout })}
                />
              </div>
            )}
          </>
        )}
        {view === "albums" && !albumOpen && !libraryPage && sidebar && (
          <>
            <div className="g-pagehead">
              <h1 className="g-pagetitle" style={arranging ? { color: "var(--accent)" } : undefined}>
                {t(arranging ? "albums.arrange" : "nav.albums")}
              </h1>
              <span className="g-pagesub">
                {arranging
                  ? t("albums.arrangeSub")
                  : warm.albums
                    ? tn("albums.countLabel", shownAlbums(warm.albums, albumQuery, hidden.isAlbum).length)
                    : "\u00a0"}
              </span>
            </div>
            <div className="g-spacer" data-tauri-drag-region="" />
            {arranging ? (
              <button className="g-uploadbtn" onClick={() => setAlbumArranging(false)}>
                {t("albums.arrangeDone")}
              </button>
            ) : (
              <div className="g-tools">
                <button className="g-tool" onClick={(e) => {
                  const r = e.currentTarget.getBoundingClientRect();
                  setToolMenu({ kind: "albumSort", x: r.right, y: r.bottom + 6 });
                }} title={t("sort.title")}>
                  <SortIcon size={18} />
                  <ChevronDownIcon size={15} />
                </button>
                <button className="mfv-btn" onClick={() => setAlbumCreating(true)} title={t("albums.newAlbum")}>
                  <LibraryAddIcon size={16} />
                  <span>{t("albums.newAlbum")}</span>
                </button>
              </div>
            )}
          </>
        )}
        {view === "albums" && !albumOpen && !libraryPage && !sidebar && (
          <>
            {/* Same order as the timeline: the sort/filter control first, the search after. */}
            <button
              className="g-filterpill"
              onClick={(e) => {
                const r = e.currentTarget.getBoundingClientRect();
                setAlbumSortAt({ x: r.left, y: r.bottom + 6 });
              }}
              title={t(ALBUM_SORTS.find((s) => s.key === albumSort)!.labelKey)}
            >
              <FilterIcon size={13} />
              <span>{t(ALBUM_SORTS.find((s) => s.key === albumSort)!.labelKey)}</span>
            </button>
            <div className="g-search">
              <SearchIcon size={15} />
              <input
                className="g-searchfield"
                placeholder={t("albums.searchHint")}
                value={albumQuery}
                onChange={(e) => setAlbumQuery(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape") {
                    setAlbumQuery("");
                    e.currentTarget.blur();
                  }
                }}
              />
              {albumQuery && (
                <button
                  className="g-searchx"
                  title={t("photos.closeSearch")}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => setAlbumQuery("")}
                >
                  <CloseIcon size={14} />
                </button>
              )}
            </div>
            <div className="g-spacer" data-tauri-drag-region={sidebar ? "" : undefined} />
          </>
        )}
        {/* Just the crumb back to the list plus a drag region. The album's cover, title,
            count and actions all live in the masthead at the top of the grid. */}
        {view === "albums" && albumOpen && (
          <>
            <button
              className="g-back"
              onClick={() => {
                // A hidden album was opened from Hidden, and goes back there.
                if (hidden.isAlbum(albumOpen.uid)) setLibraryPage("hidden");
                setAlbumOpen(null);
              }}
              title={hidden.isAlbum(albumOpen.uid) ? t("hidden.title") : t("albums.backToAlbums")}
            >
              <ChevronLeftIcon />
            </button>
            <div className="g-spacer" data-tauri-drag-region={sidebar ? "" : undefined} />
          </>
        )}
        {view === "shared" && !sharedAlbumOpen && (
          <>
            {sidebar ? (
              <div className="g-pagehead">
                <h1 className="g-pagetitle">{t("nav.shared")}</h1>
                {sharedCount != null && <span className="g-pagesub">{sharedCount}</span>}
              </div>
            ) : (
              <>
                <button className="g-back" onClick={() => goToView("albums")} title={t("albums.backToAlbums")}>
                  <ChevronLeftIcon />
                </button>
                <span className="g-crumbtitle">{t("nav.shared")}</span>
                {!!sharedCount && <span className="g-crumbcount">{sharedCount}</span>}
              </>
            )}
            <div className="g-spacer" data-tauri-drag-region={sidebar ? "" : undefined} />
            {/* Android's control for the same choice: one pill that turns round,
                not two that compete. The arrow says which way the sharing goes and
                the swap mark says a click flips it. It sits at the row's end, apart
                from the title it would otherwise read as part of. */}
            <button
              className="g-filterpill g-sharedpill"
              onClick={() => setSharedTab(sharedTab === "with" ? "by" : "with")}
              title={t("shared.flip")}
            >
              <span className="g-shareway">
                {sharedTab === "with" ? <CallReceivedIcon /> : <CallMadeIcon />}
              </span>
              <span>{t(sharedTab === "with" ? "shared.withMe" : "shared.byMe")}</span>
              <span className="g-shareswap">
                <SwapHorizIcon />
              </span>
            </button>
          </>
        )}
        {/* The open shared album takes the row the tab pill was using. The name does
            not rename here: an album reached through sharing may not be the reader's
            to rename, and the one that is has its own screen where it can be. */}
        {view === "shared" && sharedAlbumOpen && (
          <>
            <button
              className="g-back"
              onClick={() => setSharedAlbumOpen(null)}
              title={t("shared.back")}
            >
              <ChevronLeftIcon />
            </button>
          </>
        )}
        {view === "trash" && sidebar && (
          <>
            <div className="g-pagehead">
              <h1 className="g-pagetitle">{t("nav.trash")}</h1>
              <span className="g-pagesub">
                {shownTrashCount === null ? "\u00a0" : tn(myFilesOn ? "myFilesView.selectedCount" : "common.photoCount", shownTrashCount)}
              </span>
              {emptyingLine}
            </div>
            <div className="g-spacer" data-tauri-drag-region="" />
            <div ref={setTrashTools} />
            {!!trashCount && (
              <button
                className="mfv-btn danger"
                disabled={!!emptying}
                onClick={() => setConfirmEmpty([...trashListed.current])}
                title={t("trash.emptyAction")}
              >
                <DeleteForeverIcon size={16} />
                <span>{t("trash.emptyAction")}</span>
              </button>
            )}
          </>
        )}
        {view === "trash" && !sidebar && (
          <>
            {/* No redundant "Trash" label; the nav already says which view this is. A
                count of nothing is not worth a pill, and neither is emptying an empty
                trash, so both wait until there is something in there. */}
            {!!shownTrashCount && <span className="g-headpill count">{shownTrashCount}</span>}
            {!!trashCount && (
              <button className="g-chip danger" disabled={!!emptying} onClick={() => setConfirmEmpty([...trashListed.current])}>
                {t("trash.emptyAction")}
              </button>
            )}
            {emptyingLine}
          </>
        )}
        {((view === "trash" && !sidebar) || (view === "shared" && sharedAlbumOpen)) && (
          <div className="g-spacer" data-tauri-drag-region={sidebar ? "" : undefined} />
        )}
        {/* In the sidebar layout the upload button lives on the sidebar instead, and
            the avatar with it, so the top bar's right side clears for the window
            buttons that tuck into that corner. */}
        {!sidebar && (
          <button
            className={`g-uploadbtn ${uploads.running ? "busy" : ""}`}
            onClick={() => openUpload()}
            title={
              uploads.running
                ? t(uploads.albumStep ? "photos.addingToAlbumProgress" : "photos.uploadingProgress", {
                    progress: uploads.progressLabel,
                  })
                : t("photos.uploadTitle")
            }
          >
            <span className="g-uparrow">
              <UploadArrowIcon size={16} />
            </span>
            {uploads.running ? uploads.progressLabel : t("upload.title")}
          </button>
        )}
        {!sidebar && (
          <Avatar
            initial={account?.initial ?? email.charAt(0).toUpperCase()}
            storageFraction={account && account.maxSpace > 0 ? account.usedSpace / account.maxSpace : 0}
            uploading={uploads.running}
            // The timeline's own first read, and whatever the host is syncing
            // behind it: the same signal the tray's status line shows. An upload
            // outranks both, and says so in its own colour.
            syncing={(loading || mountBusy) && !uploads.running}
            onClick={() => setMenuOpen((o) => !o)}
            onArrowClick={() => openUpload()}
          />
        )}
      </div>
      )}

      {menuOpen && !sidebar && (
        <ProfileMenu
          placement={sidebar ? "sidebar" : "topright"}
          account={account}
          onClose={() => setMenuOpen(false)}
          onSettings={() => {
            setMenuOpen(false);
            openSettings();
          }}
          onSignOut={() => {
            setMenuOpen(false);
            onSignOut();
          }}
        />
      )}

      {whatsNewOpen && (
        <WhatsNew
          onClose={() => {
            setWhatsNewOpen(false);
            updateSettings({ ...settings, whatsNewSeen: WHATS_NEW_ID });
            void askDriveBackupAfterWhatsNew();
          }}
        />
      )}

      {backupPrompt && (
        <Confirm
          title={t("driveBackupPrompt.title")}
          message={`${backupPrompt.map((item) => `\u2022 ${t(`driveBackupPrompt.${item}`)}`).join("\n")}\n\n${t("driveBackupPrompt.note")}`}
          confirmLabel={t("settings.sharedBackupTurnOn")}
          cancelLabel={t("driveBackupPrompt.notNow")}
          onConfirm={() => answerDriveBackupPrompt(true)}
          onCancel={() => answerDriveBackupPrompt(false)}
        />
      )}


      {(view === "photos" || hiddenTools) && filterShown.value && (
        <FilterPanel
          categories={categories}
          onToggleCategory={toggleCategory}
          mediaType={mediaType}
          onMediaType={setMediaType}
          labels={hiddenTools ? [] : labelsByUse}
          labelFilter={labelFilter}
          onLabelFilter={pickLabelsInPanel}
          page={filterPage}
          onPage={setFilterPage}
          omitVideoCategory={sidebar}
          anchor={sidebar ? filterAnchor : undefined}
          activeCount={hiddenTools ? hiddenFilterCount : activeFilterCount}
          onReset={resetFilter}
          onClose={closeFilter}
          closing={filterShown.leaving}
        />
      )}

      {/* The category rail stays put whether or not the search is active, and its chips
          keep the focus in the search box (mousedown preventDefault) so they can be toggled
          mid-search. The indexing readout rides along here rather than in a row of its own. */}
      {view === "photos" &&
        !uidFilter &&
        (!sidebar || indexing) && (
        <div className="g-catrail">
          {!sidebar &&
            CATEGORIES.map((c) => (
              <button
                key={c.key}
                className={`g-chip ${categories.has(c.key) ? "sel" : ""}`}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => toggleCategory(c.key)}
              >
                {t(`category.${c.key}`)}
              </button>
            ))}
          {indexing && (
            <span className="g-indexing">
              {t("photos.indexing", { done: Object.keys(meta).length, total: items.length })}
            </span>
          )}
        </div>
      )}

      {view === "myfiles" ? (
        <MyFiles
          active={!settingsOpen && !uploadOpen}
          layout={readAlbumLayout(settings.myFilesLayout)}
          onLayout={(myFilesLayout) => updateSettings({ ...settings, myFilesLayout })}
          reloadKey={reloadKey}
          focus={myFilesFocus}
          divertDrops={uploads.divertDrops}
          claimUpload={claimMyFilesUpload}
          onImport={(files, move) => {
            void uploads.startMyFilesImport([], files, move, true);
            openUpload();
          }}
          onToast={setToast}
          onTransfer={setMyFilesTransfer}
          onPlace={setMyFilesPlace}
          onComputers={() => goToView("computers")}
          offline={offline}
        />
      ) : view === "computers" ? (
        <Computers
          reloadKey={reloadKey}
          layout={readAlbumLayout(settings.computersLayout)}
          onLayout={(computersLayout) => updateSettings({ ...settings, computersLayout })}
          onToast={setToast}
          onOpen={(device) => {
            goToView("myfiles");
            setMyFilesFocus({ folderUid: device.rootFolderUid, uid: "", device: device.name });
          }}
        />
      ) : (
      /* Albums and Shared run their own selection, so only bind ours here. */
      <div
        className={`g-scroll${view === "albums" && libraryPage === "map" ? " map-mode" : ""}${
          (findOpen && view === "photos" && uidFilter?.personId) ||
          ((dateEditUids || placeEditUids || metaEdit) && (view === "photos" || view === "albums"))
            ? " with-panel"
            : ""
        }`}
        ref={scrollRef}
        onWheel={onWheel}
        onContextMenu={(e) => {
          // The empty space answers here, so the shell's own menu does not open over the page.
          e.preventDefault();
          e.stopPropagation();
          const onDialog = (e.target as HTMLElement).closest(".cf-backdrop, .st-backdrop, .ap-veil, .lbx");
          const keyed = view === "photos" && !onDialog && fromKeyboard(e) ? keyboardTarget(selected) : null;
          if (keyed) {
            const cell = scrollRef.current?.querySelector(`[data-uid="${CSS.escape(keyed.uids[0])}"]`);
            setPhotoMenu({ ...menuPoint(e, cell?.getBoundingClientRect()), target: keyed.uids[0] });
          } else if (!onDialog && backgroundActions.length > 0) setBackgroundAt({ x: e.clientX, y: e.clientY });
        }}
        {...(view === "photos"
          ? sel.containerProps
          : hiddenTools
            ? hiddenSel.containerProps
            : peopleOn
              ? peopleSelection.containerProps
              : view === "trash" || (view === "albums" && (albumOpen || !libraryPage || libraryPage === "duplicates"))
                ? { onMouseDown: (e: React.MouseEvent) => pageBandStart.current?.(e) }
                : {})}
      >
        {/* A gentle cross-fade on the view swap, keyed to the view, so switching tabs
            fades in rather than snapping. */}
        <div key={view} className="g-viewfade">
        {view === "albums" ? (
          <>
            {albumOpen && (
              <AlbumHero
                heroRef={heroRef}
                cover={albumOpen.coverUid ? albumCoverThumbs[albumOpen.coverUid] : null}
                title={photoArranging ? t("albums.arrangePhotos") : albumOpen.name || t("albums.untitled")}
                accent={photoArranging}
                sub={
                  photoArranging
                    ? arrangeState.selected > 0
                      ? tn("selection.count", arrangeState.selected)
                      : t("albums.arrangePhotosSub")
                    : `${albumSpan ? photoSpanLabel(albumSpan, locale) : albumDateLabel(albumOpen.lastActivityTime)} · ${tn("common.photoCount", albumOpen.photoCount)}`
                }
              >
                {photoArranging ? (
                  <>
                    <button
                      className="g-heroact"
                      title={t("albums.arrangeStart")}
                      onClick={() => arrange("start")}
                      disabled={arrangeState.selected === 0}
                    >
                      <ArrowUpIcon size={17} />
                      <span>{t("albums.arrangeStart")}</span>
                    </button>
                    <button
                      className="g-heroact"
                      title={t("albums.arrangeEnd")}
                      onClick={() => arrange("end")}
                      disabled={arrangeState.selected === 0}
                    >
                      <ArrowDownIcon size={17} />
                      <span>{t("albums.arrangeEnd")}</span>
                    </button>
                    <button className="g-heroact" title={t("common.cancel")} onClick={() => arrange("cancel")}>
                      <CloseIcon size={17} />
                      <span>{t("common.cancel")}</span>
                    </button>
                    <button className="g-uploadbtn" onClick={() => arrange("done")}>
                      {t("albums.arrangeDone")}
                    </button>
                  </>
                ) : (
                <>
                <button
                  className="g-heroact"
                  title={t("albums.addPhotos")}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setAddPhotosAt({ x: r.left, y: r.bottom + 4 });
                  }}
                  disabled={albumBusy}
                >
                  <PlusIcon size={17} />
                  <span>{t("albums.addPhotos")}</span>
                </button>
                <button
                  className="g-heroact"
                  title={t("selection.download")}
                  onClick={() => void downloadAlbumAll()}
                  disabled={downloading || albumPhotoUids.length === 0}
                >
                  <DownloadIcon size={17} />
                  <span>{t("selection.download")}</span>
                </button>
                <button
                  className="g-heroact"
                  title={t("albums.share")}
                  onClick={() => setAlbumShareTarget(albumOpen)}
                  disabled={albumBusy}
                >
                  <ShareIcon size={17} />
                  <span>{t("albums.share")}</span>
                </button>
                <button
                  className="g-heroact"
                  title={t("albums.more")}
                  onClick={(e) => {
                    const r = e.currentTarget.getBoundingClientRect();
                    setAlbumMoreAt({ x: r.right, y: r.bottom + 4 });
                  }}
                  disabled={albumBusy}
                >
                  <MoreHorizIcon size={17} />
                  <span>{t("albums.more")}</span>
                </button>
                </>
                )}
              </AlbumHero>
            )}
            {albumOpen && <div className="g-albumhero-spacer" ref={heroSpacerRef} aria-hidden />}
            {libraryPage === "calendar" ? (
              <CalendarView
                items={calendarItems}
                layout={readCalendarLayout(settings.calendarLayout)}
                month={calendarMonth}
                onMonth={setCalendarMonth}
                onOpenDay={(title, uids) => openFiltered({ name: title, uids: new Set(uids), back: "calendar" })}
              />
            ) : libraryPage === "map" ? (
              <MapView
                points={mapPoints}
                progress={places && !places.finished && places.reading ? { done: places.done, total: places.total } : null}
                settled={places?.finished ?? false}
                onOpen={(uids) => openFiltered({ name: t("library.map"), uids: new Set(uids), back: "map" })}
                title={sidebar ? t("library.map") : undefined}
                onOpenPlace={(name, uids) => openFiltered({ name, uids: new Set(uids), back: "map" })}
              />
            ) : libraryPage === "collection" ? (
              collectionSection ? (
                <EntryGrid
                  entries={
                    collectionSection === "themes"
                      ? themeCards
                      : memoryEntries[collectionSection === "onthisday" ? "onThisDay" : "seasons"]
                  }
                  cardSize={Math.round((albumCellSize * 140) / 190)}
                  onOpen={(entry) => openFiltered({ name: entry.name, uids: new Set(entry.uids), back: "collection" })}
                />
              ) : (
                <CollectionPage
                  sections={collectionSections}
                  cardSize={Math.round((albumCellSize * 140) / 190)}
                  onOpen={(entry) => openFiltered({ name: entry.name, uids: new Set(entry.uids), back: "collection" })}
                />
              )
            ) : libraryPage === "people" && settings.localFaces ? (
              <LocalPeoplePage
                named={localEntries.named}
                unnamed={localEntries.unnamed}
                suggestions={localEntries.suggestions}
                onMerge={async (unnamed, named) => {
                  await localFaces.act("facePersonMerge", { from: unnamed.personId, into: named.personId });
                }}
                onDismiss={async (unnamed, named) => {
                  await localFaces.act("faceSuggestionDismiss", { unnamed: unnamed.personId, named: named.personId });
                }}
                loose={localFaces.people?.loose ?? { faces: [], total: 0 }}
                names={localEntries.named.map((e) => e.name)}
                onNameFaces={async (faceIds, name) => {
                  await localFaces.act("faceNameFaces", { faceIds, name });
                }}
                onRejectFaces={async (faceIds) => {
                  await localFaces.act("faceRejectFaces", { faceIds });
                }}
                hidden={localEntries.hidden}
                onShow={async (entry) => {
                  await localFaces.act("facePersonShow", { id: entry.personId });
                }}
                selected={peopleSel}
                onToggle={togglePerson}
                onContext={(entry, e) => setPeopleMenu({ x: e.clientX, y: e.clientY, entry })}
                loaded={localEntries.loaded}
                scanning={scanLine}
                cardSize={Math.round((albumCellSize * 140) / 190)}
                onOpen={(entry) => {
                  if (!peopleSelection.wasDragging())
                    openFiltered({ name: entry.name, uids: new Set(entry.uids), back: "people", personId: entry.personId });
                }}
              />
            ) : libraryPage === "hidden" ? (
              <Hidden
                access={hiddenAccess}
                onAccess={setHiddenAccess}
                photos={hiddenShown}
                byName={timelineSort.by === "name"}
                filterActive={hiddenFilterCount > 0}
                sel={hiddenSel}
                albums={hiddenAlbums}
                cellSize={cellSize}
                cardSize={Math.round((albumCellSize * 140) / 190)}
                onOpenPhoto={(uid) => {
                  const at = hiddenShown.findIndex((p) => p.uid === uid);
                  if (at >= 0) setLightboxIdx(at);
                }}
                onOpenAlbum={(album) => {
                  setLibraryPage(null);
                  setAlbumOpen(album);
                }}
                onEditDate={openDateEdit}
                onEditPlace={openPlaceEdit}
                onEditMeta={openMetaEdit}
                onFavorite={(uids, favorite) => void favoriteSelected(favorite, uids)}
                onRename={(uid) => void openRenamePhoto(uid)}
                onDownload={(uids) => void runSelection(() => downloadSelected(uids))}
                offline={offlineUids}
                onOffline={(uids, keep) =>
                  void runSelection(() => (keep ? offlineAddSelected(uids) : offlineRemoveSelected(uids)))
                }
                onTrash={setConfirmTrash}
                busy={selectionBusy}
                onUnhidePhotos={(uids) => void hidePhotos(uids, false)}
                onUnhideAlbum={(album) => void hideAlbum(album, false)}
              />
            ) : libraryPage === "fixdates" ? (
              <FixDates
                items={items}
                loading={loading}
                onEditDate={(uids, byName) => openDateEdit(uids, byName ? "name" : "set")}
                onView={(uids, at) => {
                  openFiltered({ name: t("fixDates.title"), uids: new Set(uids), back: "fixdates" });
                  setOpenOnShow(at);
                }}
              />
            ) : libraryPage === "duplicates" ? (
              <Duplicates
                bandStart={pageBandStart}
                onView={(uids, at) => {
                  openFiltered({ name: t("duplicates.title"), uids: new Set(uids), back: "duplicates" });
                  setOpenOnShow(at);
                }}
                onTrashed={(uids) => {
                  const gone = new Set(uids);
                  gone.forEach(dropPreview);
                  setItems((prev) => prev.filter((it) => !gone.has(it.uid)));
                }}
              />
            ) : libraryPage ? (
              <LibraryPage
                kind={libraryPage}
                state={libraryPage === "labels" ? (localLabels.loaded ? "ready" : "loading") : (drive?.state ?? "loading")}
                data={drive?.data ?? null}
                local={libraryPage === "labels"}
                entries={libraryPage === "people" ? peopleEntries : labelEntries}
                // The person card's own width at the album list's default size, and in step with it after.
                cardSize={Math.round((albumCellSize * 140) / 190)}
                onOpen={(entry) => openFiltered({ name: entry.name, uids: new Set(entry.uids), back: libraryPage })}
                onRetry={() => loadDrive(true)}
              />
            ) : (
              <>
                {!albumOpen && !albumQuery && !sidebar && <LibraryTiles tiles={libraryTiles} />}
                <Albums
                  cellSize={cellSize}
                  albumCellSize={albumCellSize}
                  query={albumQuery}
                  sort={albumSort}
                  layout={albumLayout}
                  order={albumOrder}
                  onOrderChange={(order) => updateSettings({ ...settings, albumOrder: order })}
                  arranging={arranging}
                  photoOrder={albumPhotoMode}
                  arrangement={albumPhotoOrder.order}
                  photoOrderReady={!albumOpen || albumPhotoOrder.ready}
                  photoArranging={photoArranging && !!albumOpen}
                  arrangeCommand={arrangeCommand}
                  onArrangeState={setArrangeState}
                  onArrangeSave={albumPhotoOrder.save}
                  onArrangeEnd={() => setPhotoArranging(false)}
                  open={albumOpen}
                  onOpenChange={(a) => {
                    setAlbumOpen(a);
                  }}
                  localUids={localUids}
                  offlineUids={offlineUids}
                  reloadKey={reloadKey}
                  initial={warm.albums}
                  onChanged={reloadWithHidden}
                  onPhotoUids={setAlbumPhotoUids}
                  onSpan={setAlbumSpan}
                  onEditDate={openDateEdit}
                  onEditPlace={openPlaceEdit}
                  onEditMeta={openMetaEdit}
                  onCompress={setCompressAsk}
                  onMakeGif={setGifFor}
                  onDateEditStarted={startedRun}
                  contentsRequest={albumContents}
                  slideshowRequest={albumSlideshow}
                  onAlbumContext={(album, e) =>
                    setAlbumMenu({ x: e.clientX, y: e.clientY, target: album })
                  }
                  favoriteUids={favoriteUids}
                  onFavoriteChanged={handleFavoriteChanged}
                  onData={warm.putAlbums}
                  hidden={hidden}
                  bandStart={pageBandStart}
                />
              </>
            )}
          </>
        ) : view === "shared" ? (
          <>
            {sharedAlbumOpen && (
              <AlbumHero
                heroRef={heroRef}
                cover={sharedAlbumOpen.coverUid ? albumCoverThumbs[sharedAlbumOpen.coverUid] : null}
                title={sharedAlbumOpen.name || t("albums.untitled")}
                sub={[
                  ...(sharedSpan
                    ? [photoSpanLabel(sharedSpan, locale)]
                    : sharedAlbumOpen.lastActivityTime
                      ? [albumDateLabel(sharedAlbumOpen.lastActivityTime)]
                      : []),
                  ...(sharedCount != null
                    ? [
                        tn("common.photoCount", sharedCount),
                      ]
                    : []),
                ].join(" · ")}
              >
                <button
                  className="g-heroact"
                  title={t("selection.download")}
                  onClick={() => void downloadAlbumAll(sharedAlbumPhotoUids)}
                  disabled={downloading || sharedAlbumPhotoUids.length === 0}
                >
                  <DownloadIcon size={17} />
                  <span>{t("selection.download")}</span>
                </button>
                {/* Only the owner manages who it is shared with; one shared with the reader
                    is someone else's to change. */}
                {sharedTab === "by" && (
                  <button
                    className="g-heroact"
                    title={t("shared.manage")}
                    onClick={() =>
                      setAlbumShareTarget({
                        uid: sharedAlbumOpen.uid,
                        name: sharedAlbumOpen.name,
                        photoCount: sharedAlbumOpen.photoCount ?? 0,
                        coverUid: sharedAlbumOpen.coverUid,
                        lastActivityTime: sharedAlbumOpen.lastActivityTime ?? 0,
                      })
                    }
                  >
                    <ShareIcon size={17} />
                    <span>{t("shared.manage")}</span>
                  </button>
                )}
              </AlbumHero>
            )}
            {sharedAlbumOpen && <div className="g-albumhero-spacer" ref={heroSpacerRef} aria-hidden />}
            <Shared
              cellSize={cellSize}
              tab={sharedTab}
              open={sharedAlbumOpen}
              onOpenChange={setSharedAlbumOpen}
              reloadKey={reloadKey}
              initial={sharedTab === "by" ? warm.shared : warm.sharedWithMe}
              onCount={setSharedCount}
              onData={(rows) => (sharedTab === "by" ? warm.putShared(rows) : warm.putSharedWithMe(rows))}
              onPhotoUids={setSharedAlbumPhotoUids}
              onSpan={setSharedSpan}
              invitations={invitations}
              onInvitationAnswered={(uid) => {
                setInvitations((list) => list.filter((i) => i.uid !== uid));
                loadInvitations();
              }}
            />
          </>
        ) : view === "trash" ? (
          <Trash
            bandStart={pageBandStart}
            cellSize={cellSize}
            reloadKey={reloadKey + trashReload}
            initial={warm.trash}
            initialFiles={warm.trashFiles}
            onListed={onTrashListed}
            myFiles={myFilesOn}
            onRestored={bumpReload}
            onData={warm.putTrash}
            onFilesData={warm.putTrashFiles}
            prefs={trashPrefs}
            onPrefs={(trashView) => updateSettings({ ...settings, trashView })}
            toolsSlot={trashTools}
          />
        ) : (
          <>
            {error && <div className="g-error">{error}</div>}

            {((loading && items.length === 0) || !hidingKnown) && <PhotoGridSkeleton count={30} cellSize={cellSize} />}

            {albumMatches.length > 0 && (
              <section className="g-sres">
                <h3 className="g-sres-title">{t("nav.albums")}</h3>
                <div className="g-sres-row">
                  {albumMatches.map((a) => (
                    <button
                      key={a.uid}
                      className="g-sres-album"
                      onClick={() => {
                        setQuery("");
                        goToView("albums");
                        setAlbumOpen(a);
                      }}
                    >
                      <span className="g-sres-cover">
                        {a.coverUid && albumMatchCovers[a.coverUid] ? (
                          <img src={albumMatchCovers[a.coverUid]!} alt="" draggable={false} />
                        ) : null}
                      </span>
                      <span className="g-sres-name">{a.name || t("albums.untitled")}</span>
                      <span className="g-sres-count">
                        {tn("common.photoCount", a.photoCount)}
                      </span>
                    </button>
                  ))}
                </div>
              </section>
            )}

            {!loading && hidingKnown && shown.length === 0 && albumMatches.length === 0 && !error && (
              <div className="g-empty">
                <p className="g-empty-title">
                  {activeFilterCount > 0 || namesSearched ? t("photos.noMatches") : t("photos.noPhotos")}
                </p>
                {!(activeFilterCount > 0 || namesSearched) && (
                  <p className="g-empty-sub">{t("photos.noPhotosSub")}</p>
                )}
                {namesSearched && indexing && (
                  <p className="g-empty-sub">{t("photos.stillIndexing")}</p>
                )}
              </div>
            )}

            {hidingKnown && <VirtualSections
              scrollRef={scrollRef}
              sections={virtualSections}
              cellSize={cellSize}
              pills={{
                label: timelineSort.by === "name" ? undefined : (s) => (s.key === t("search.byContent") ? null : s.key),
                toTop: selected.size === 0,
              }}
              header={timelineSort.by === "name" ? undefined : (s) => (
                <div className="g-monthhdr">
                  <span className="g-monthtitle">{s.key}</span>
                  <span className="g-monthcount">
                    {tn("common.photoCount", s.items.length)}
                  </span>
                </div>
              )}
              grid={(_, items) => (
                <PhotoGrid
                  items={items}
                  cellSize={cellSize}
                  selected={selected}
                  onToggle={sel.toggle}
                  onOpen={onCellClick}
                  onContext={onCellContext}
                  outlined={photoTarget?.outlined}
                  offlineUids={offlineUids}
                  localUids={localUids}
                />
              )}
            />}
          </>
        )}
        </div>
      </div>
      )}
      {dateEditUids && (view === "photos" || view === "albums") && (
        <DateEditPanel
          key={`${dateEditMode}-${dateEditOpens}`}
          initialMode={dateEditMode}
          uids={dateEditUids}
          status={dateStatus}
          onStarted={() => {
            setDateStatus(null); // not the last run's result until the first reading of this one
            startedRun("date");
            sel.settleAfter(dateEditUids);
          }}
          onClose={() => setDateEditUids(null)}
          top={scrollRef.current?.offsetTop ?? 0}
        />
      )}
      {placeEditUids && (view === "photos" || view === "albums") && (
        <PlaceEditPanel
          uids={placeEditUids}
          status={dateStatus}
          onStarted={() => {
            startedRun("place");
            sel.settleAfter(placeEditUids);
          }}
          onClose={() => setPlaceEditUids(null)}
          top={scrollRef.current?.offsetTop ?? 0}
        />
      )}
      {metaEdit && (view === "photos" || view === "albums") && (
        <MetaEditPanel
          key={metaEdit.kind}
          kind={metaEdit.kind}
          uids={metaEdit.uids}
          status={dateStatus}
          onStarted={() => {
            startedRun("meta");
            sel.settleAfter(metaEdit.uids);
          }}
          onClose={() => setMetaEdit(null)}
          top={scrollRef.current?.offsetTop ?? 0}
        />
      )}
      {findOpen && view === "photos" && uidFilter?.personId && settings.localFaces && (
        <PersonFindPanel
          personId={uidFilter.personId}
          name={uidFilter.name}
          version={localFaces.status?.version ?? 0}
          act={localFaces.act}
          onClose={() => setFindOpen(false)}
          top={scrollRef.current?.offsetTop ?? 0}
        />
      )}
      {peopleOn && <Marquee rect={peopleSelection.marquee} />}
      {view === "albums" && libraryPage === "people" && settings.localFaces && (
        <SelectionBar
          count={peopleSel.size}
          busy={peopleBusy}
          countKey="common.peopleCount"
          onCancel={() => setPeopleSel(new Set())}
          onMergePeople={
            peopleSel.size >= 2
              ? () =>
                  void runPeople(async () => {
                    await mergeIntoOne([...peopleSel]);
                    setPeopleSel(new Set());
                  })
              : undefined
          }
          onRejectPeople={() => setRejectPeople([...peopleSel])}
        />
      )}
      {peopleMenu && (
        <ContextMenu
          x={peopleMenu.x}
          y={peopleMenu.y}
          onClose={() => setPeopleMenu(null)}
          actions={[
            {
              key: "open",
              label: t("faces.open"),
              onSelect: () =>
                openFiltered({
                  name: peopleMenu.entry.name,
                  uids: new Set(peopleMenu.entry.uids),
                  back: "people",
                  personId: peopleMenu.entry.personId,
                }),
            },
            {
              key: "select",
              label: t(peopleSel.has(peopleMenu.entry.personId!) ? "faces.deselect" : "faces.select"),
              onSelect: () => togglePerson(peopleMenu.entry, false),
            },
            {
              key: "merge",
              label: t("faces.mergeWith"),
              icon: <CallMergeIcon />,
              separator: true,
              onSelect: () => setMergeFor(peopleMenu.entry),
            },
            {
              key: "hide",
              label: t("faces.hide"),
              icon: <VisibilityOffIcon />,
              onSelect: () => setHidePeople([peopleMenu.entry.personId!]),
            },
            {
              key: "reject",
              label: t("faces.notPerson"),
              danger: true,
              onSelect: () => setRejectPeople([peopleMenu.entry.personId!]),
            },
          ]}
        />
      )}
      {mergeFor && (
        <PersonPicker
          people={allPeople.filter((e) => e.personId !== mergeFor.personId)}
          onCancel={() => setMergeFor(null)}
          onPick={async (other) => {
            await mergeIntoOne([mergeFor.personId!, other.personId!]);
            setMergeFor(null);
          }}
        />
      )}
      {explorerOff !== null && (
        <Confirm
          title={t("explorerOff.title")}
          message={explorerOff > 0 ? tn("explorerOff.messageLeft", explorerOff, { count: explorerOff.toLocaleString(locale) }) : t("explorerOff.message")}
          confirmLabel={t("explorerOff.openSettings")}
          cancelLabel={t("common.close")}
          onCancel={() => setExplorerOff(null)}
          onConfirm={() => {
            setExplorerOff(null);
            // The File Explorer switch sits on the Storage page on Windows, the one place this shows.
            openSettings("storage");
          }}
        />
      )}
      {hidePeople && (
        <Confirm
          title={t("faces.hideTitle")}
          message={t("faces.hideMessage")}
          confirmLabel={t("faces.hideAction")}
          onCancel={() => setHidePeople(null)}
          onConfirm={() => {
            const ids = hidePeople;
            setHidePeople(null);
            void runPeople(async () => {
              for (let i = 0; i < ids.length; i++) await localFaces.act("facePersonHide", { id: ids[i] });
              setPeopleSel(new Set());
            });
          }}
        />
      )}
      {rejectPeople && (
        <Confirm
          title={t("faces.notPersonTitle")}
          message={t("faces.notPersonMessage")}
          confirmLabel={t("faces.notPersonAction")}
          danger
          onCancel={() => setRejectPeople(null)}
          onConfirm={() => {
            const ids = rejectPeople;
            setRejectPeople(null);
            void runPeople(async () => {
              for (let i = 0; i < ids.length; i++) {
                if (i < ids.length - 1) await rpc("facePersonReject", { id: ids[i] });
                else await localFaces.act("facePersonReject", { id: ids[i] });
              }
              setPeopleSel(new Set());
            });
          }}
        />
      )}
      {settingsOpen && (
        <Settings
          startPage={settingsPage}
          settings={settings}
          onChange={updateSettings}
          onClose={() => setSettingsOpen(false)}
          drive={drive}
          onDriveRefresh={() => loadDrive(true)}
          faces={localFaces}
          labels={localLabels}
          account={account}
          onSignOut={onSignOut}
          activity={activity}
          onOpenActivity={() => openUpload()}
          onMyFilesImport={(folders, files, move) => {
            void uploads.startMyFilesImport(folders, files, move);
            openUpload();
          }}
          onOpenDuplicates={sidebar ? undefined : () => openLibrary("duplicates")}
          onOpenPhoto={(uid, uids) => {
            setSettingsOpen(false);
            openFiltered({ name: t("scanMisses.title"), uids: new Set(uids), back: "people" });
            setOpenOnShow(uid);
          }}
        />
      )}
      {uploadOpen && (
        <Upload
          status={uploads.status}
          running={uploads.running}
          error={uploads.error}
          nothingFound={uploads.nothingFound}
          notMedia={uploads.notMedia}
          start={uploads.start}
          startImport={uploads.startImport}
          cancel={uploads.cancel}
          clear={uploads.clear}
          sync={syncInfo}
          into={uploadInto}
          onClose={() => setUploadOpen(false)}
          onOpenMyFilesFolder={
            myFilesOn
              ? (folderUid, path) => {
                  setUploadOpen(false);
                  goToView("myfiles");
                  setMyFilesFocus({ folderUid, uid: "", folderPath: path });
                }
              : undefined
          }
        />
      )}
      </div>
      </div>

      {!sidebar && (
        <div className="g-dock">
          <button className={`g-tab ${view === "photos" ? "sel" : ""}`} onClick={() => goToView("photos")}>
            <NavPhotosIcon size={17} />
            <span>{t("nav.photos")}</span>
          </button>
          <button
            className={`g-tab ${view === "albums" || view === "shared" ? "sel" : ""}`}
            onClick={() => goToView("albums")}
          >
            <NavAlbumsIcon size={17} />
            <span>{t("nav.albums")}</span>
          </button>
          <button className={`g-tab ${view === "trash" ? "sel" : ""}`} onClick={() => goToView("trash")}>
            <NavTrashIcon size={17} />
            <span>{t("nav.trash")}</span>
          </button>
        </div>
      )}

      {settings.debug && <DebugHud itemCount={items.length} />}

      {loading && items.length > 0 && view === "photos" && (
        <div className="g-loadhint">{t("photos.loadingThumbnails")}</div>
      )}

      {/* The timeline's own selection, so it cannot linger over a view that runs
          its own (the trash offers restore for the same keys). */}
      {view === "photos" && (
        <>
          <Marquee rect={sel.marquee} />
          <SelectionBar
            count={selected.size}
            videoCount={selectedVideoCount}
            busy={selectionBusy}
            onCancel={sel.clear}
            onAddToAlbum={offeredFor(uidFilter?.back === "hidden", "album") ? () => setPickAlbum("selection") : undefined}
            onLabels={settings.driveLabels && offeredFor(uidFilter?.back === "hidden", "labels") ? () => openLabelPicker() : undefined}
            onEditDate={() => openDateEdit([...selected])}
            onEditPlace={() => openPlaceEdit([...selected])}
            onCompress={offeredFor(uidFilter?.back === "hidden", "compress") ? () => setCompressAsk([...selected]) : undefined}
            onMakeGif={oneVideo && offeredFor(uidFilter?.back === "hidden", "makeGif") ? () => setGifFor(oneVideo) : undefined}
            onMakeCollage={
              collageUids && offeredFor(uidFilter?.back === "hidden", "makeCollage") ? () => setCollageFor(collageUids) : undefined
            }
            onDownload={() => void runSelection(() => downloadSelected())}
            onDownloadZip={offeredFor(uidFilter?.back === "hidden", "downloadZip") ? () => zip.start([...selected], sel.clear) : undefined}
            // Local copies to free exist only in the File Explorer folder, on Windows.
            onFreeUp={isWindows ? () => void runSelection(freeUpSelected) : undefined}
            onOfflineAdd={
              allSelectedOffline ? undefined : () => void runSelection(() => offlineAddSelected())
            }
            onOfflineRemove={
              allSelectedOffline ? () => void runSelection(() => offlineRemoveSelected()) : undefined
            }
            onTrash={() => setConfirmTrash("selection")}
            onHide={uidFilter?.back === "hidden" ? undefined : () => setConfirmHide([...selected])}
            onUnhide={
              uidFilter?.back === "hidden"
                ? () =>
                    void runSelection(async () => {
                      await hidePhotos([...selected], false);
                      sel.clear();
                    })
                : undefined
            }
            onRemoveFromPerson={
              uidFilter?.personId && settings.localFaces
                ? () =>
                    void runSelection(async () => {
                      await localFaces.act("facePersonRemovePhotos", { id: uidFilter.personId, uids: [...selected] });
                      sel.clear();
                    })
                : undefined
            }
            onSetCover={
              uidFilter?.personId &&
              settings.localFaces &&
              selected.size === 1 &&
              localEntries.named.some((e) => e.personId === uidFilter.personId)
                ? () =>
                    void runSelection(async () => {
                      await localFaces.act("facePersonCover", { id: uidFilter.personId, uid: [...selected][0] });
                      sel.clear();
                    })
                : undefined
            }
          />
        </>
      )}

      {toolMenu && (
        <ContextMenu
          x={toolMenu.x}
          y={toolMenu.y}
          align="end"
          onClose={() => setToolMenu(null)}
          actions={
            toolMenu.kind === "sort"
              ? [
                  {
                    key: "taken",
                    label: t("sort.taken"),
                    icon: <CalendarIcon />,
                    checked: timelineSort.by === "taken",
                    onSelect: () => setTimelineSort((s) => ({ ...s, by: "taken" })),
                  },
                  {
                    key: "name",
                    label: t("sort.name"),
                    icon: <TextIcon />,
                    checked: timelineSort.by === "name",
                    onSelect: () => setTimelineSort((s) => ({ ...s, by: "name" })),
                  },
                  {
                    key: "asc",
                    label: t("sort.ascending"),
                    icon: <ArrowUpIcon />,
                    checked: timelineSort.asc,
                    separator: true,
                    onSelect: () => setTimelineSort((s) => ({ ...s, asc: true })),
                  },
                  {
                    key: "desc",
                    label: t("sort.descending"),
                    icon: <ArrowDownIcon />,
                    checked: !timelineSort.asc,
                    onSelect: () => setTimelineSort((s) => ({ ...s, asc: false })),
                  },
                ]
              : albumViewActions
          }
        />
      )}

      {albumSortAt && (
        <ContextMenu
          x={albumSortAt.x}
          y={albumSortAt.y}
          onClose={() => setAlbumSortAt(null)}
          actions={albumViewActions}
        />
      )}

      {backgroundAt && backgroundActions.length > 0 && (
        <ContextMenu x={backgroundAt.x} y={backgroundAt.y} actions={backgroundActions} onClose={() => setBackgroundAt(null)} />
      )}

      {albumMenu && (
        <ContextMenu
          x={albumMenu.x}
          y={albumMenu.y}
          actions={albumActions}
          onClose={() => setAlbumMenu(null)}
        />
      )}

      {/* "Add photos": the library picker, or files from this computer straight into the album. */}
      {addPhotosAt && albumOpen && (
        <ContextMenu
          x={addPhotosAt.x}
          y={addPhotosAt.y}
          onClose={() => setAddPhotosAt(null)}
          actions={[
            {
              key: "library",
              label: t("albums.addFromLibrary"),
              icon: <LibraryAddIcon />,
              onSelect: () => setAddPhotosOpen(true),
            },
            {
              key: "computer",
              label: t("albums.addFromComputer"),
              icon: <UploadArrowIcon />,
              onSelect: () => void uploadIntoAlbum(albumOpen),
            },
          ]}
        />
      )}

      {/* The open album's "More" dropdown, anchored under the top-bar button. */}
      {albumMoreAt && albumOpen && (
        <ContextMenu
          x={albumMoreAt.x}
          y={albumMoreAt.y}
          onClose={() => setAlbumMoreAt(null)}
          actions={[
            {
              key: "slideshow",
              label: t("slideshow.albumPlay"),
              icon: <SlideshowIcon />,
              onSelect: () => setAlbumSlideshow((n) => n + 1),
            },
            {
              key: "contents",
              label: t("viewer.contents"),
              icon: <ListIcon />,
              onSelect: () => setAlbumContents((n) => n + 1),
            },
            {
              key: "photos:newest",
              label: t("albums.photosNewest"),
              checked: albumPhotoMode === "newest",
              separator: true,
              onSelect: () => setPhotoOrder("newest"),
            },
            {
              key: "photos:oldest",
              label: t("albums.photosOldest"),
              checked: albumPhotoMode === "oldest",
              onSelect: () => setPhotoOrder("oldest"),
            },
            {
              key: "photos:custom",
              label: t("albums.sortCustom"),
              checked: albumPhotoMode === "custom",
              onSelect: () => setPhotoOrder("custom"),
            },
            {
              key: "photos:arrange",
              label: t("albums.arrangePhotos"),
              icon: <DragHandleIcon />,
              disabled: albumPhotoUids.length < 2,
              onSelect: () => setPhotoArranging(true),
            },
            {
              key: "rename",
              label: t("albums.rename"),
              icon: <PencilIcon />,
              onSelect: () => {
                setAlbumTarget(albumOpen);
                setAlbumRenaming(true);
              },
            },
            hidden.isAlbum(albumOpen.uid)
              ? {
                  key: "unhide",
                  label: t("hidden.unhideAlbum"),
                  icon: <VisibilityIcon />,
                  onSelect: () => void hideAlbum(albumOpen, false),
                }
              : {
                  key: "hide",
                  label: t("hidden.hideAlbum"),
                  icon: <VisibilityOffIcon />,
                  onSelect: () => setConfirmHideAlbum(albumOpen),
                },
            {
              key: "delete",
              label: t("albums.delete"),
              icon: <TrashIcon />,
              separator: true,
              danger: true,
              onSelect: () => {
                setAlbumTarget(albumOpen);
                setAlbumConfirmDelete(true);
              },
            },
          ]}
        />
      )}

      {photoMenu && (
        <ContextMenu
          x={photoMenu.x}
          y={photoMenu.y}
          actions={photoActions}
          onClose={() => setPhotoMenu(null)}
        />
      )}

      {renamingPhoto && (
        <NameDialog
          title={t("photos.renameTitle")}
          confirmLabel={t("selection.rename")}
          initial={renamingPhoto.name}
          placeholder={t("photos.namePlaceholder")}
          busy={renameBusy}
          onConfirm={(name) => void renamePhoto(name)}
          onCancel={() => setRenamingPhoto(null)}
        />
      )}

      {gifFor && (
        <GifMaker
          uid={gifFor}
          onClose={() => setGifFor(null)}
          onSaved={() => {
            setGifFor(null);
            sel.settleAfter([gifFor]);
            setToast(t("gif.toast"));
            bumpReload();
          }}
        />
      )}

      {collageFor && (
        <Collage
          uids={collageFor}
          candidates={collageCandidates}
          cellSize={cellSize}
          onClose={() => setCollageFor(null)}
          onSaved={() => {
            setCollageFor(null);
            sel.settleAfter(collageFor);
            setToast(t("collage.toast"));
            bumpReload();
          }}
        />
      )}

      {compressAsk && (
        <Confirm
          title={t("compress.confirmTitle")}
          message={tn("compress.confirmMessage", compressAsk.length)}
          confirmLabel={t("compress.confirm", { count: compressAsk.length })}
          onConfirm={() => void startCompress(compressAsk)}
          onCancel={() => setCompressAsk(null)}
        />
      )}

      {zip.ui}
      {(downloading || toast || compressStatus || myFilesTransfer) && (
        <div className="g-toast">
          {!downloading && !toast && myFilesTransfer ? (
            myFilesTransfer
          ) : !downloading && !toast && compressStatus ? (
            <div className="g-toast-save cc-toast">
              <span>
                {t("compress.running", {
                  done: compressStatus.done,
                  total: compressStatus.total,
                  saved: formatBytes(compressStatus.savedBytes),
                })}
              </span>
              <div className="st-progress" role="progressbar">
                <div
                  className="st-progress-fill"
                  style={{
                    width: `${compressStatus.total > 0 ? Math.round((100 * (compressStatus.done + compressStatus.current)) / compressStatus.total) : 0}%`,
                  }}
                />
              </div>
              <button className="cc-stop" onClick={() => void rpc("stopCloudCompress").catch(() => {})}>
                {t("dateEdit.stop")}
              </button>
            </div>
          ) : downloading ? (
            saveProgress && saveProgress.total > 0 ? (
              <DownloadProgress
                label={t("download.progress", {
                  done: saveProgress.done,
                  total: saveProgress.total,
                })}
                done={saveProgress.done}
                failed={saveProgress.failed}
                total={saveProgress.total}
              />
            ) : (
              t("download.running")
            )
          ) : (
            toast
          )}
        </div>
      )}

      {confirmHide && (
        <Confirm
          title={t("hidden.confirmTitle")}
          message={t("hidden.confirmMessage")}
          confirmLabel={t("selection.hide")}
          onCancel={() => setConfirmHide(null)}
          onConfirm={() => {
            const uids = confirmHide;
            setConfirmHide(null);
            void runSelection(async () => {
              await hidePhotos(uids, true);
              sel.settleAfter(uids);
            });
          }}
        />
      )}

      {confirmHideAlbum && (
        <Confirm
          title={t("hidden.confirmAlbumTitle")}
          message={t("hidden.confirmAlbumMessage")}
          confirmLabel={t("hidden.hideAlbum")}
          onCancel={() => setConfirmHideAlbum(null)}
          onConfirm={() => {
            const album = confirmHideAlbum;
            setConfirmHideAlbum(null);
            void hideAlbum(album, true);
          }}
        />
      )}

      {confirmTrash && (
        <Confirm
          title={t("confirm.trashTitle")}
          message={tn("confirm.trashCount", uidsOf(confirmTrash).length)}
          confirmLabel={t("confirm.trashConfirm")}
          danger
          onCancel={() => setConfirmTrash(null)}
          onConfirm={() => {
            setConfirmTrash(null);
            void runSelection(() => trashSelected(confirmTrash));
          }}
        />
      )}

      {confirmEmpty && (
        <Confirm
          title={t("confirm.emptyTitle")}
          message={t("confirm.emptyMessage")}
          confirmLabel={t("confirm.emptyConfirm")}
          danger
          irreversible
          onCancel={() => setConfirmEmpty(null)}
          onConfirm={() => {
            setConfirmEmpty(null);
            void emptyTrash(confirmEmpty);
          }}
        />
      )}

      {pickLabels && (
        <LabelPicker
          keys={pickLabels}
          labels={localLabels.labels}
          act={localLabels.act}
          onClose={() => setPickLabels(null)}
        />
      )}

      {pickAlbum && (
        <AlbumPicker
          count={uidsOf(pickAlbum).length}
          busy={albumBusy}
          onPick={(albumUid) => void addSelectedToAlbum(albumUid, pickAlbum)}
          onCancel={() => setPickAlbum(null)}
        />
      )}

      {albumCreating && (
        <NameDialog
          title={t("albums.newTitle")}
          confirmLabel={t("albums.create")}
          busy={albumBusy}
          onConfirm={(name) => void createAlbum(name)}
          onCancel={() => {
            uploadIntoCreated.current = false;
            setAlbumCreating(false);
          }}
        />
      )}

      {albumRenaming && albumTarget && (
        <NameDialog
          title={t("albums.renameTitle")}
          confirmLabel={t("albums.rename")}
          initial={albumTarget.name}
          busy={albumBusy}
          onConfirm={(name) => void renameAlbum(name)}
          onCancel={() => setAlbumRenaming(false)}
        />
      )}

      {albumShareTarget && (
        <ShareDialog
          nodeUid={albumShareTarget.uid}
          name={albumShareTarget.name || t("albums.untitled")}
          kind="album"
          onClose={() => setAlbumShareTarget(null)}
        />
      )}

      {sharingPhoto && (
        <ShareDialog
          nodeUid={sharingPhoto.uid}
          name={sharingPhoto.name}
          kind="photo"
          onClose={() => setSharingPhoto(null)}
        />
      )}

      {/* Deleting an album skips the trash, so the album itself never comes back
          even when every photo in it does. */}
      {albumConfirmDelete && albumTarget && (
        <Confirm
          title={t("confirm.deleteAlbumTitle")}
          message={t("confirm.deleteAlbumMessage")}
          confirmLabel={t("albums.delete")}
          danger
          irreversible
          onCancel={() => setAlbumConfirmDelete(false)}
          onConfirm={() => {
            setAlbumConfirmDelete(false);
            void deleteAlbum();
          }}
        />
      )}

      {albumStranded !== null && (
        <AlbumPhotoLossDialog
          count={albumStranded}
          busy={albumBusy}
          onSaveToTimeline={() => void deleteAlbum({ saveToTimeline: true })}
          onDeletePhotos={() => void deleteAlbum({ force: true })}
          onCancel={() => setAlbumStranded(null)}
        />
      )}

      {current && (
        <Lightbox
          uid={current.uid}
          onDateEditStarted={startedRun}
          onCompress={(uid) => setCompressAsk([uid])}
          onMakeGif={(uid) => setGifFor(uid)}
          inHidden={currentHidden}
          detailsExtra={
            showFaces || showLabels ? (
              <>
                {showLabels && (
                  <PhotoLabels
                    photoKey={current.uid.slice(current.uid.indexOf("~") + 1)}
                    labels={localLabels.labels}
                    act={localLabels.act}
                    onAdd={() => setPickLabels([current.uid.slice(current.uid.indexOf("~") + 1)])}
                  />
                )}
                {showFaces && (
                  <PhotoFaces
                    uid={current.uid}
                    names={localEntries.named.map((e) => e.name)}
                    version={localFaces.status?.version ?? 0}
                    act={localFaces.act}
                  />
                )}
              </>
            ) : undefined
          }
          isLocal={localUids.has(current.uid)}
          isOffline={offlineUids.has(current.uid)}
          // Only ever a definite answer, never a guess. A known video branches the
          // viewer straight to playback without waiting for the details; anything not
          // yet known is left undefined so the viewer falls back to the media type in
          // the details it fetches anyway. Passing "image" on a missing tag is what made
          // an untagged video unplayable: it looked definite, so the fallback that would
          // have caught it never ran.
          kind={videoKind(current)}
          fallbackUrl={cachedThumbnail(current.uid) ?? thumbUrl(current.uid)}
          hasPrev={lightboxIdx! > 0}
          hasNext={lightboxIdx! < viewerList.length - 1}
          onPrev={() => setLightboxIdx((i) => (i === null ? i : Math.max(0, i - 1)))}
          onNext={() =>
            setLightboxIdx((i) => (i === null ? i : Math.min(viewerList.length - 1, i + 1)))
          }
          items={viewerItems}
          index={lightboxIdx!}
          onJump={setLightboxIdx}
          onClose={() => {
            // The Hidden page stays under the viewer; it is brought to the photo the viewer ended on.
            if (hiddenTools) document.querySelector(`.hd-page [data-uid="${CSS.escape(current.uid)}"]`)?.scrollIntoView({ block: "nearest" });
            setLightboxIdx(null);
          }}
          onTrashed={handleTrashed}
          onRenamed={handleRenamed}
          onEdited={handleEdited}
          isFavorite={!!current.tags?.includes(TAG.Favorite)}
          onFavoriteChanged={handleFavoriteChanged}
          onOpenAlbum={
            hidden.isPhoto(current.uid)
              ? undefined
              : (album) => {
                  setLightboxIdx(null);
                  setQuery("");
                  goToView("albums");
                  setAlbumOpen(album);
                }
          }
          hiding={
            hidden.photos.has(current.uid.slice(current.uid.lastIndexOf("~") + 1))
              ? { hidden: true, toggle: () => void hidePhotos([current.uid], false) }
              : hidden.isPhoto(current.uid)
                ? undefined
                : { hidden: false, toggle: () => setConfirmHide([current.uid]) }
          }
        />
      )}

      {uploads.dragging && (
        <div className="g-dropveil">
          <div className="g-dropveil-inner">
            <div className="g-dropveil-icon">↑</div>
            <p className="g-dropveil-title">{t("photos.dropTitle")}</p>
            <p className="g-dropveil-sub">{t("photos.dropSub")}</p>
          </div>
        </div>
      )}

      {addPhotosOpen && albumOpen && (
        <AlbumAddPhotos
          albumName={albumOpen.name || t("albums.untitled")}
          candidates={albumCandidates}
          cellSize={cellSize}
          busy={albumBusy}
          search={pickerSearch}
          onConfirm={(uids) => void addPhotosToOpenAlbum(uids)}
          onClose={() => setAddPhotosOpen(false)}
        />
      )}

      {uploads.review && (
        <ImportReview
          items={uploads.review}
          checks={uploads.checks}
          reasons={uploads.reasons}
          progress={uploads.status.importing}
          onConfirm={(exclude, albums) => {
            openUpload();
            void uploads.confirmImport(exclude, albums, true);
          }}
          onDiscard={() => void uploads.discardImport()}
        />
      )}
    </div>
  );
}
