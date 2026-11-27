import { useState, useEffect, useCallback, useMemo, useRef, lazy, Suspense } from "react";
import { Switch, Route, useLocation } from "wouter";
import { queryClient, apiRequest, cmsContentQueryOptions, readCachedList, writeCachedList, BOOKS_CACHE_KEY } from "./lib/queryClient";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { Toaster } from "@/components/ui/toaster";
import { TooltipProvider } from "@/components/ui/tooltip";
import { ThemeProvider, useTheme } from "@/components/theme-provider";
import { CATALOG_TREE, findBookPath } from "@/components/app-sidebar";
import { WelcomeScreen, LibraryCatalogView, CategoryDetailView, SubCategoryDetailView } from "@/components/welcome-screen";
// Heavy, route-specific screens are code-split so the home page paints without
// downloading the reader/acharya code. They load on demand (and are prefetched
// in the background once the app is idle — see prefetchReaderChunk below).
const AcharyasPage = lazy(() =>
  import("@/components/acharyas-page").then((m) => ({ default: m.AcharyasPage })),
);
const BookReader = lazy(() =>
  import("@/components/book-reader").then((m) => ({ default: m.BookReader })),
);
const MuttsPage = lazy(() =>
  import("@/components/mutts-page").then((m) => ({ default: m.MuttsPage })),
);
/** Warms the BookReader chunk ahead of the user opening a book. */
export const prefetchReaderChunk = () => import("@/components/book-reader");
/** Warms the mutts page chunk, whose load also preloads its card images. */
const prefetchMuttsChunk = () => import("@/components/mutts-page");
import { ReaderNavSidebar, useBookChapters } from "@/components/reader-nav-sidebar";
import { useIsMobile } from "@/hooks/use-mobile";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { ArrowLeft, ChevronRight, Globe, LogIn, LogOut, Settings, User, Search, Check, ChevronsUpDown, Menu, Plus, Minus } from "lucide-react";
import { MyLibraryPanel } from "@/components/my-library-panel";
import { setLastRead } from "@/lib/last-read";
import { readPrerenderBootstrap } from "@/lib/prerender-bootstrap";
import { getFontScale, setFontScale, MIN_FONT_SCALE, MAX_FONT_SCALE, FONT_SCALE_STEP } from "@/lib/font-scale";
import { Avatar, AvatarImage, AvatarFallback } from "@/components/ui/avatar";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { PreferencesDialog } from "@/components/preferences-dialog";
import { ThemeToggle } from "@/components/theme-toggle";
import NotFound from "@/pages/not-found";
const AuthPage = lazy(() => import("@/pages/auth-page"));
const TranslatePage = lazy(() => import("@/pages/translate-page"));
import { useTranslation } from "@/lib/translations";
import { useDomTranslation } from "@/lib/site-translations";
import { translateContent, bookAuthorTranslations } from "@/lib/content-translations";
import type { Book, Language } from "@shared/schema";
import { fuzzyFilter } from "@/lib/fuzzy-search";
import { MUTT_SECTIONS } from "@/lib/advaita-mutts";

interface CommentaryOption {
  authorName: string;
  authorTitle: string | null;
  languageCodes: string[];
}

interface CommentaryOptions {
  authors: CommentaryOption[];
  languages: { code: string; name: string }[];
}

interface VerseBreadcrumb {
  bookTitle: string;
  /** One crumb per section level, outermost first (any depth). */
  sections: { path: number[]; title: string }[];
  verseLabel: string;
  numericLabel: string;
}

const SLUG_ALIASES: Record<string, string> = {
  "katha-upanishad-bhashya": "kathopanishad",
  "isha-upanishad-bhashya": "ishavasya-upanishad",
  "bhagavad-gita": "srimad-bhagavad-gita",
};

function HomePageContent() {
  const [location, setLocation] = useLocation();
  const locationRef = useRef(location);
  locationRef.current = location;
  
  const [selectedBookId, setSelectedBookId] = useState<string | null>(null);
  const [selectedVerseId, setSelectedVerseId] = useState<string | null>(null);
  const [selectedContent, setSelectedContent] = useState("");
  // The right "Commentary & Insight" panel was removed. Keep a no-op setter so the
  // existing navigation handlers stay unchanged; the value is no longer read anywhere.
  const setShowTranslationPanel = (_open: boolean) => {};
  const [selectedAuthor, setSelectedAuthor] = useState<string | null>(null);
  const [langSearchOpen, setLangSearchOpen] = useState(false);
  const [langSearchQuery, setLangSearchQuery] = useState("");
  const [selectedCommentaryLanguage, setSelectedCommentaryLanguage] = useState<string | null>(() => {
    const legacyAliases: Record<string, string> = {
      en: "english", sa: "devanagari", sanskrit: "devanagari",
      hi: "hindi", kn: "kannada", te: "telugu", ta: "tamil",
      de: "german", fr: "french", es: "spanish",
      zh: "mandarin", chinese: "mandarin", ar: "arabic",
    };
    const normalize = (code: string | null): string => {
      if (!code) return "english";
      const c = code.toLowerCase().trim();
      if (legacyAliases[c]) return legacyAliases[c];
      return c || "english";
    };
    if (typeof window !== 'undefined') {
      return normalize(localStorage.getItem('preferredLanguage'));
    }
    return 'english';
  });
  const [fontScale, setFontScaleState] = useState<number>(() => getFontScale());
  const [navigateToVerse, setNavigateToVerse] = useState<number | null>(null);
  const [currentVerseNumber, setCurrentVerseNumber] = useState<number>(1);
  // Section path open in chapter view, e.g. [1] or [1, 1, 31]. null = verse view.
  const [chapterViewPath, setChapterViewPath] = useState<number[] | null>(null);
  const [selectedCategoryId, setSelectedCategoryId] = useState<string | null>(null);
  const [selectedSubCategoryId, setSelectedSubCategoryId] = useState<string | null>(null);
  const [showLibraryCatalog, setShowLibraryCatalog] = useState(false);
  // Acharyas (guru-parampara) view: showAcharyas toggles the page; slug = detail.
  const [showAcharyas, setShowAcharyas] = useState(false);
  const [selectedAcharyaSlug, setSelectedAcharyaSlug] = useState<string | null>(null);
  const [rightPanelCollapsed, setRightPanelCollapsed] = useState(() => {
    return typeof window !== 'undefined' && window.innerWidth < 1024;
  });
  const [verseBreadcrumb, setVerseBreadcrumb] = useState<VerseBreadcrumb | null>(null);
  const [coverBook, setCoverBook] = useState<{ bookId: string; title: string } | null>(null);
  // Bumped to ask the open BookReader to show its cover / table-of-contents view.
  const [readerCoverSignal, setReaderCoverSignal] = useState(0);
  const [pendingNoteText, setPendingNoteText] = useState<string | null>(null);
  const [showMyLibrary, setShowMyLibrary] = useState(false);
  const [urlInitialized, setUrlInitialized] = useState(false);
  const [mobileInitialPanelShown, setMobileInitialPanelShown] = useState(false);
  const [showPreferences, setShowPreferences] = useState(false);
  const [readerNavCollapsed, setReaderNavCollapsed] = useState(false);
  const isMobile = useIsMobile();
  const { user, isLoading: authLoading, isAuthenticated: isLoggedIn } = useAuth();
  const { setTheme } = useTheme();
  const { t, locale } = useTranslation(selectedCommentaryLanguage);
  useDomTranslation(locale);
  const tc = (text: string | null | undefined, map: Record<string, Record<string, string>>) => translateContent(text, map, locale);

  const { data: allBooks } = useQuery<Book[]>({
    queryKey: ["/api/books"],
    ...cmsContentQueryOptions,
    // Paint real book names instantly from the last-seen list, then refetch in
    // the background. initialDataUpdatedAt: 0 marks the cache as stale so a
    // fresh fetch still runs on mount and silently reconciles any changes.
    initialData: () => readCachedList<Book>(BOOKS_CACHE_KEY),
    initialDataUpdatedAt: 0,
  });

  // Persist the freshest book list so the next visit can hydrate from it.
  useEffect(() => {
    writeCachedList(BOOKS_CACHE_KEY, allBooks);
  }, [allBooks]);

  // Once the home screen is painted and the browser is idle, warm the (code-split)
  // BookReader chunk in the background. Opening a book then uses cached JS instead
  // of blocking on a network fetch — background loading without slowing first paint.
  useEffect(() => {
    if (selectedBookId) return; // already reading — chunk is loading anyway
    const w = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (w.requestIdleCallback) {
      const id = w.requestIdleCallback(() => { void prefetchReaderChunk(); void prefetchMuttsChunk(); }, { timeout: 3000 });
      return () => w.cancelIdleCallback?.(id);
    }
    const t = setTimeout(() => { void prefetchReaderChunk(); void prefetchMuttsChunk(); }, 1500);
    return () => clearTimeout(t);
  }, [selectedBookId]);

  const { data: allLanguages } = useQuery<Language[]>({
    queryKey: ["/api/languages"],
  });

  const { data: commentaryOptions } = useQuery<CommentaryOptions>({
    queryKey: ["/api/books", selectedBookId, "commentary-options"],
    enabled: !!selectedBookId,
    ...cmsContentQueryOptions,
  });

  const readerChapters = useBookChapters(selectedBookId || undefined);
  const selectedBook = useMemo(() => allBooks?.find(b => b.id === selectedBookId), [allBooks, selectedBookId]);

  const headerLanguages = useMemo(() => {
    return [
      { code: "english", name: "English", searchTerms: "english" },
      { code: "devanagari", name: "संस्कृतम्", searchTerms: "sanskrit devanagari samskritam" },
      { code: "hindi", name: "हिन्दी", searchTerms: "hindi" },
      { code: "kannada", name: "ಕನ್ನಡ", searchTerms: "kannada" },
      { code: "telugu", name: "తెలుగు", searchTerms: "telugu" },
      { code: "tamil", name: "தமிழ்", searchTerms: "tamil" },
      { code: "german", name: "Deutsch", searchTerms: "german deutsch" },
      { code: "french", name: "Français", searchTerms: "french francais français" },
      { code: "spanish", name: "Español", searchTerms: "spanish espanol español" },
      { code: "mandarin", name: "中文", searchTerms: "mandarin chinese zhongwen 中文" },
      { code: "arabic", name: "العربية", searchTerms: "arabic arabi العربية" },
      { code: "pt", name: "Português", searchTerms: "portuguese portugues português" },
      { code: "ru", name: "Русский", searchTerms: "russian russkiy русский" },
      { code: "id", name: "Bahasa Indonesia", searchTerms: "indonesian bahasa indonesia" },
      { code: "ja", name: "日本語", searchTerms: "japanese nihongo 日本語" },
      { code: "pcm", name: "Naijá", searchTerms: "nigerian pidgin naija" },
      { code: "arz", name: "مصري", searchTerms: "egyptian arabic masri مصري" },
      { code: "vi", name: "Tiếng Việt", searchTerms: "vietnamese tieng viet" },
      { code: "ha", name: "Hausa", searchTerms: "hausa" },
      { code: "tr", name: "Türkçe", searchTerms: "turkish turkce türkçe" },
      { code: "ko", name: "한국어", searchTerms: "korean hangugeo 한국어" },
      { code: "th", name: "ไทย", searchTerms: "thai ไทย" },
      { code: "it", name: "Italiano", searchTerms: "italian italiano" },
      { code: "si", name: "සිංහල", searchTerms: "sinhalese sinhala සිංහල" },
      { code: "uk", name: "Українська", searchTerms: "ukrainian ukrainska українська" },
      { code: "fa", name: "فارسی", searchTerms: "persian farsi فارسی" },
      { code: "ku", name: "Kurdî", searchTerms: "kurdish kurdi kurdî" },
      { code: "az", name: "Azərbaycan", searchTerms: "azeri azerbaijani azərbaycan" },
      { code: "mn", name: "Монгол", searchTerms: "mongolian mongol монгол" },
      { code: "bo", name: "བོད་སྐད", searchTerms: "tibetan bodskad བོད་སྐད" },
      { code: "my", name: "မြန်မာ", searchTerms: "burmese myanmar မြန်မာ" },
      { code: "ms", name: "Bahasa Melayu", searchTerms: "malay melayu bahasa" },
      { code: "gu", name: "ગુજરાતી", searchTerms: "gujarati ગુજરાતી" },
      { code: "bho", name: "भोजपुरी", searchTerms: "bhojpuri भोजपुरी" },
      { code: "as", name: "অসমীয়া", searchTerms: "assamese অসমীয়া" },
      { code: "ks", name: "कॉशुर", searchTerms: "kashmiri कॉशुर" },
      { code: "mr", name: "मराठी", searchTerms: "marathi मराठी" },
      { code: "kok", name: "कोंकणी", searchTerms: "konkani कोंकणी" },
      { code: "ml", name: "മലയാളം", searchTerms: "malayalam മലയാളം" },
      { code: "pa", name: "ਪੰਜਾਬੀ", searchTerms: "punjabi ਪੰਜਾਬੀ" },
      { code: "bn", name: "বাংলা", searchTerms: "bengali bangla বাংলা" },
      { code: "mni", name: "মণিপুরী", searchTerms: "manipuri মণিপুরী" },
      { code: "ne", name: "नेपाली", searchTerms: "nepali नेपाली" },
      { code: "ur", name: "اردو", searchTerms: "urdu اردو" },
      { code: "or", name: "ଓଡ଼ିଆ", searchTerms: "odia oriya ଓଡ଼ିଆ" },
      { code: "sd", name: "سنڌي", searchTerms: "sindhi سنڌي" },
    ];
  }, []);

  const filteredHeaderLanguages = useMemo(() => {
    if (!langSearchQuery.trim()) return headerLanguages;
    return fuzzyFilter(headerLanguages, langSearchQuery, lang => [lang.name, lang.searchTerms, lang.code]);
  }, [headerLanguages, langSearchQuery]);

  const currentLangLabel = useMemo(() => {
    const lang = headerLanguages.find(l => l.code === (selectedCommentaryLanguage || "english"));
    return lang?.name || "English";
  }, [headerLanguages, selectedCommentaryLanguage]);

  const headerAuthors = useMemo(() => {
    if (!commentaryOptions) return [];
    if (!selectedCommentaryLanguage) return commentaryOptions.authors;
    const langAliases: Record<string, string[]> = {
      "english": ["english", "en"], "en": ["english", "en"],
      "hi": ["hi", "hindi"], "hindi": ["hi", "hindi"],
      "de": ["de", "german"], "german": ["de", "german"],
      "fr": ["fr", "french"], "french": ["fr", "french"],
      "es": ["es", "spanish"], "spanish": ["es", "spanish"],
      "zh": ["zh", "mandarin", "chinese"], "mandarin": ["zh", "mandarin", "chinese"], "chinese": ["zh", "mandarin", "chinese"],
      "ar": ["ar", "arabic"], "arabic": ["ar", "arabic"],
      "kn": ["kn", "kannada"], "kannada": ["kn", "kannada"],
      "te": ["te", "telugu"], "telugu": ["te", "telugu"],
      "ta": ["ta", "tamil"], "tamil": ["ta", "tamil"],
    };
    const matchCodes = langAliases[selectedCommentaryLanguage] || [selectedCommentaryLanguage];
    return commentaryOptions.authors.filter(a => a.languageCodes.some(c => matchCodes.includes(c)));
  }, [commentaryOptions, selectedCommentaryLanguage]);

  useEffect(() => {
    if (headerAuthors.length > 0) {
      const currentValid = selectedAuthor && headerAuthors.some(a => a.authorName === selectedAuthor);
      if (!currentValid) {
        setSelectedAuthor(headerAuthors[0].authorName);
      }
    }
  }, [headerAuthors]);

  const [prefsApplied, setPrefsApplied] = useState(false);
  useEffect(() => {
    if (!user || prefsApplied) return;
    if (user.preferredLanguage) {
      const prefLegacyAliases: Record<string, string> = {
        en: "english", sa: "devanagari", sanskrit: "devanagari",
        hi: "hindi", kn: "kannada", te: "telugu", ta: "tamil",
        de: "german", fr: "french", es: "spanish",
        zh: "mandarin", chinese: "mandarin", ar: "arabic",
      };
      const normalizedLang = prefLegacyAliases[user.preferredLanguage.toLowerCase().trim()] || user.preferredLanguage;
      setSelectedCommentaryLanguage(normalizedLang);
      localStorage.setItem('preferredLanguage', normalizedLang);
    }
    if (user.preferredAuthor) {
      setSelectedAuthor(user.preferredAuthor);
    }
    if (user.preferredTheme && (user.preferredTheme === "light" || user.preferredTheme === "dark")) {
      setTheme(user.preferredTheme);
    }
    if (user.preferredFontScale) {
      const scale = parseFloat(user.preferredFontScale);
      if (!Number.isNaN(scale)) {
        setFontScaleState(setFontScale(scale));
      }
    }
    setPrefsApplied(true);
  }, [user]);

  const handleGlobalLanguageChange = useCallback((langCode: string) => {
    setSelectedCommentaryLanguage(langCode);
    localStorage.setItem('preferredLanguage', langCode);
    if (isLoggedIn) {
      apiRequest("PATCH", "/api/user/preferred-language", { language: langCode }).catch(console.error);
    }
  }, [isLoggedIn]);

  const handleFontScaleChange = useCallback((next: number) => {
    const applied = setFontScale(next);
    setFontScaleState(applied);
    // Persist to the account so the choice follows logged-in users across devices.
    if (isLoggedIn) {
      apiRequest("PATCH", "/api/user/preferred-font-scale", { scale: applied }).catch(console.error);
    }
  }, [isLoggedIn]);

  useEffect(() => {
    const handleResize = () => {
      if (window.innerWidth < 1024) {
        setRightPanelCollapsed(true);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  const urlParts = location.replace(/^\//, '').split('/').filter(Boolean);
  // /mutts is a standalone page, not a grantha slug.
  const isMuttsUrl = urlParts[0] === 'mutts';
  const muttsSectionFromUrl = isMuttsUrl ? urlParts[1] ?? null : null;
  const muttFromUrl = isMuttsUrl ? urlParts[2] ?? null : null;
  const bookSlugFromUrl = urlParts[0] && urlParts[0] !== 'auth' && !isMuttsUrl ? urlParts[0] : null;
  const isChapterUrl = urlParts[1] === 'chapter';
  // /<slug>/chapter/<n>[/<n>...] — one segment per section level, any depth.
  const chapterPathFromUrl = isChapterUrl
    ? urlParts.slice(2).map((p) => parseInt(p, 10)).filter((n) => !isNaN(n))
    : [];
  const chapterPathKey = chapterPathFromUrl.join(".");
  const verseNumberFromUrl = !isChapterUrl && urlParts[1] ? parseInt(urlParts[1], 10) : null;

  // A pre-rendered grantha URL already carries its book id, so the deep link
  // resolves on the first render instead of waiting for the 83KB catalogue.
  // Without this, opening /panchadasi/1 rendered the *home* page first and only
  // switched to the grantha once /api/books had landed — measured at 8.4s on
  // fast 3G. See server/shell.ts.
  useEffect(() => {
    if (urlInitialized) return;
    const pre = readPrerenderBootstrap();
    if (!pre || !bookSlugFromUrl || pre.slug !== bookSlugFromUrl) return;
    setSelectedBookId(pre.bookId);
    if (verseNumberFromUrl !== null && !isNaN(verseNumberFromUrl)) {
      setNavigateToVerse(verseNumberFromUrl);
      setCurrentVerseNumber(verseNumberFromUrl);
    }
    setUrlInitialized(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [urlInitialized, bookSlugFromUrl, verseNumberFromUrl]);

  useEffect(() => {
    if (urlInitialized || !allBooks) return;

    if (bookSlugFromUrl) {
      let matchedBook = allBooks.find(b => b.slug === bookSlugFromUrl);

      // Slug aliases: legacy URLs that should redirect to the new canonical slug.
      if (!matchedBook && SLUG_ALIASES[bookSlugFromUrl]) {
        const targetSlug = SLUG_ALIASES[bookSlugFromUrl];
        const aliased = allBooks.find(b => b.slug === targetSlug);
        if (aliased) {
          const tail = location.replace(/^\//, '').split('/').slice(1).join('/');
          setLocation(`/${targetSlug}${tail ? `/${tail}` : ''}`);
          return;
        }
      }

      if (matchedBook) {
        setSelectedBookId(matchedBook.id);
        if (chapterPathFromUrl.length > 0) {
          setChapterViewPath(chapterPathFromUrl);
        } else if (verseNumberFromUrl !== null && !isNaN(verseNumberFromUrl)) {
          setNavigateToVerse(verseNumberFromUrl);
          setCurrentVerseNumber(verseNumberFromUrl);
        }
      } else {
        setLocation("/");
      }
    }
    setUrlInitialized(true);
  }, [allBooks, bookSlugFromUrl, verseNumberFromUrl, chapterPathKey, urlInitialized, setLocation, location]);

  useEffect(() => {
    if (!urlInitialized || !allBooks) return;

    if (!bookSlugFromUrl) {
      if (selectedBookId) {
        setSelectedBookId(null);
        setSelectedCategoryId(null);
        setNavigateToVerse(null);
      }
      return;
    }

    let matchedBook = allBooks.find(b => b.slug === bookSlugFromUrl);
    if (!matchedBook && SLUG_ALIASES[bookSlugFromUrl]) {
      const targetSlug = SLUG_ALIASES[bookSlugFromUrl];
      const aliased = allBooks.find(b => b.slug === targetSlug);
      if (aliased) {
        const tail = location.replace(/^\//, '').split('/').slice(1).join('/');
        setLocation(`/${targetSlug}${tail ? `/${tail}` : ''}`);
        return;
      }
    }
    if (!matchedBook) return;

    if (matchedBook.id !== selectedBookId) {
      setSelectedBookId(matchedBook.id);
    }

    if (chapterPathFromUrl.length > 0) {
      if (chapterPathKey !== (chapterViewPath || []).join(".")) {
        setChapterViewPath(chapterPathFromUrl);
      }
    } else {
      if (chapterViewPath !== null) {
        setChapterViewPath(null);
      }
      if (verseNumberFromUrl !== null && !isNaN(verseNumberFromUrl) && verseNumberFromUrl !== currentVerseNumber) {
        setNavigateToVerse(verseNumberFromUrl);
        setCurrentVerseNumber(verseNumberFromUrl);
      }
    }
  }, [urlInitialized, allBooks, bookSlugFromUrl, verseNumberFromUrl, chapterPathKey]);

  const getBookSlug = useCallback((bookId: string): string | null => {
    const book = allBooks?.find(b => b.id === bookId);
    return book?.slug || null;
  }, [allBooks]);

  const handleVerseSelect = (verseId: string, content: string) => {
    setSelectedVerseId(verseId || null);
    setSelectedContent(content);
  };

  const handleBookSelect = (bookId: string) => {
    setSelectedBookId(bookId);
    setSelectedVerseId(null);
    setSelectedContent("");
    setShowTranslationPanel(false);
    setMobileInitialPanelShown(false);
    setSelectedAuthor(null);
    setNavigateToVerse(null);
    setCurrentVerseNumber(1);
    setVerseBreadcrumb(null);
    setChapterViewPath(null);
    setSelectedCategoryId(null);
    setSelectedSubCategoryId(null);
    const slug = getBookSlug(bookId);
    if (slug) {
      setLocation(`/${slug}`);
    }
  };

  /** Clears every view-selecting piece of state, without touching the URL. */
  const resetViews = () => {
    setSelectedBookId(null);
    setSelectedVerseId(null);
    setSelectedContent("");
    setShowTranslationPanel(false);
    setSelectedAuthor(null);
    setNavigateToVerse(null);
    setCurrentVerseNumber(1);
    setVerseBreadcrumb(null);
    setShowLibraryCatalog(false);
    setSelectedCategoryId(null);
    setSelectedSubCategoryId(null);
    setShowAcharyas(false);
    setSelectedAcharyaSlug(null);
  };

  const handleGoHome = () => {
    resetViews();
    setLocation("/");
  };

  // Open the guru-parampara (acharya) page. Clears book/category selection so the
  // acharya branch actually renders (it sits below the category views in the tree).
  const handleOpenAcharya = (slug?: string) => {
    setSelectedBookId(null);
    setSelectedVerseId(null);
    setSelectedContent("");
    setShowTranslationPanel(false);
    setSelectedAuthor(null);
    setNavigateToVerse(null);
    setCurrentVerseNumber(1);
    setVerseBreadcrumb(null);
    setSelectedCategoryId(null);
    setSelectedSubCategoryId(null);
    setShowLibraryCatalog(false);
    setSelectedAcharyaSlug(slug ?? null);
    setShowAcharyas(true);
  };

  // The Advaita mutt system lives at /mutts[/<section>[/<mutt>]], so the page and
  // each mutt are linkable on their own and survive reloads / back-forward.
  const handleOpenMutts = (path: string = "/mutts") => {
    resetViews();
    if (path !== location) setLocation(path);
  };

  useEffect(() => {
    if (isMobile && selectedBookId && selectedVerseId && !mobileInitialPanelShown) {
      setShowTranslationPanel(true);
      setMobileInitialPanelShown(true);
    }
  }, [isMobile, selectedBookId, selectedVerseId, mobileInitialPanelShown]);

  // Remember the reader's position so "My Library → Resume Study" can return here.
  useEffect(() => {
    if (selectedBookId && typeof currentVerseNumber === "number" && currentVerseNumber > 0) {
      setLastRead({
        bookId: selectedBookId,
        bookSlug: getBookSlug(selectedBookId) || undefined,
        bookTitle: verseBreadcrumb?.bookTitle || selectedBook?.title || undefined,
        verseNumber: currentVerseNumber,
        verseLabel: verseBreadcrumb?.verseLabel || String(currentVerseNumber),
      });
    }
  }, [selectedBookId, currentVerseNumber, verseBreadcrumb, selectedBook, getBookSlug]);

  const handleShowCoverPage = useCallback(() => {
    setChapterViewPath(null);
    setNavigateToVerse(null);
    setVerseBreadcrumb(null);
    setCurrentVerseNumber(null);
    const slug = selectedBookId ? getBookSlug(selectedBookId) : null;
    if (slug) {
      setLocation(`/${slug}`);
    }
  }, [selectedBookId, getBookSlug]);

  // Sidebar book-title button: reset navigation to the book root and tell the
  // reader to render its cover / table of contents.
  const handleShowReaderCover = useCallback(() => {
    handleShowCoverPage();
    setReaderCoverSignal((n) => n + 1);
  }, [handleShowCoverPage]);

  const handleSidebarVerseSelect = (verseNumber: number) => {
    setChapterViewPath(null);
    setNavigateToVerse(verseNumber);
    setCurrentVerseNumber(verseNumber);
    if (selectedBookId) {
      const slug = getBookSlug(selectedBookId);
      if (slug) {
        setLocation(`/${slug}/${verseNumber}`);
      }
    }
  };

  const handleLandingSelectVerse = useCallback((bookId: string, verseNumber: number) => {
    setSelectedBookId(bookId);
    setSelectedCategoryId(null);
    setSelectedSubCategoryId(null);
    setShowLibraryCatalog(false);
    setSelectedVerseId(null);
    setSelectedContent("");
    setShowTranslationPanel(false);
    setSelectedAuthor(null);
    setNavigateToVerse(verseNumber);
    setCurrentVerseNumber(verseNumber);
    setVerseBreadcrumb(null);
    setChapterViewPath(null);
    const book = allBooks?.find(b => b.id === bookId);
    if (book?.slug) {
      setLocation(`/${book.slug}/${verseNumber}`);
    }
  }, [allBooks, setLocation]);

  const handleReaderNavSelectVerse = useCallback((bookId: string, verseNumber: number) => {
    if (bookId === selectedBookId) {
      setNavigateToVerse(verseNumber);
      setCurrentVerseNumber(verseNumber);
      setChapterViewPath(null);
      const slug = getBookSlug(bookId);
      if (slug) {
        setLocation(`/${slug}/${verseNumber}`);
      }
    } else {
      handleLandingSelectVerse(bookId, verseNumber);
    }
  }, [selectedBookId, getBookSlug, setLocation, handleLandingSelectVerse]);

  // Open a section of a grantha from a landing page. `path` carries one number
  // per section level, so it works for two-level and four-level texts alike.
  const handleLandingSelectSection = useCallback((bookId: string, path: number[]) => {
    setSelectedBookId(bookId);
    setSelectedCategoryId(null);
    setSelectedSubCategoryId(null);
    setShowLibraryCatalog(false);
    setSelectedVerseId(null);
    setSelectedContent("");
    setShowTranslationPanel(false);
    setSelectedAuthor(null);
    setNavigateToVerse(null);
    setCurrentVerseNumber(1);
    setVerseBreadcrumb(null);
    setChapterViewPath(path);
    const book = allBooks?.find(b => b.id === bookId);
    if (book?.slug) {
      setLocation(`/${book.slug}/chapter/${path.join("/")}`);
    }
  }, [allBooks, setLocation]);

  const handleLandingSelectChapter = useCallback((bookId: string, adhyayNumber: number) => {
    handleLandingSelectSection(bookId, [adhyayNumber]);
  }, [handleLandingSelectSection]);

  const handleLandingSelectPart = useCallback((bookId: string, adhyayNumber: number, khandaNumber: number) => {
    handleLandingSelectSection(bookId, [adhyayNumber, khandaNumber]);
  }, [handleLandingSelectSection]);

  const handleSelectSection = useCallback((path: number[]) => {
    setChapterViewPath(path);
    if (selectedBookId) {
      const slug = getBookSlug(selectedBookId);
      if (slug) {
        setLocation(`/${slug}/chapter/${path.join("/")}`);
      }
    }
  }, [selectedBookId, getBookSlug, setLocation]);

  const handleVerseChange = useCallback((verseNumber: number) => {
    setCurrentVerseNumber(verseNumber);
    if (chapterViewPath != null) return;
    if (selectedBookId) {
      const slug = getBookSlug(selectedBookId);
      if (slug) {
        const targetPath = `/${slug}/${verseNumber}`;
        if (locationRef.current !== targetPath) {
          setLocation(targetPath);
        }
      }
    }
  }, [selectedBookId, getBookSlug, setLocation, chapterViewPath]);

  // The "My Library" button shows on every view except the pure home/welcome screen.
  const isHomeScreen = !selectedBookId && !selectedCategoryId && !selectedSubCategoryId && !showAcharyas && !showLibraryCatalog && !isMuttsUrl;

  return (
      <div className="flex h-screen w-full overflow-hidden">
        <div className="flex flex-col flex-1 min-w-0 overflow-hidden">
          <header className="border-b border-border bg-background/95 backdrop-blur-sm sticky top-0 z-10 shrink-0">
            <div className="flex items-center h-12 px-3 sm:px-4">
            <div className="flex items-center gap-2 shrink-0 cursor-pointer" onClick={handleGoHome} data-testid="header-logo">
              <img
                src="https://oneness.org.in/assets/img/favicon.png"
                alt="Advaita Vaaridhi"
                className="h-6 w-6 object-contain"
              />
              <span className="hidden sm:inline font-serif text-sm font-bold text-primary whitespace-nowrap">
                {t("advaitaVaaridhi")}
              </span>
            </div>

            <nav className="flex items-center gap-1 mx-4 min-w-0 flex-1 overflow-x-auto" data-testid="breadcrumb-nav" aria-label="Navigation">
              {(() => {
                const crumbs: { label: string; onClick?: () => void }[] = [];

                crumbs.push({ label: t("home"), onClick: handleGoHome });
                if (isMuttsUrl) {
                  const muttsSection = MUTT_SECTIONS.find(s => s.id === muttsSectionFromUrl);
                  crumbs.push({ label: "Advaita Mutts", onClick: muttsSection ? () => handleOpenMutts() : undefined });
                  if (muttsSection) crumbs.push({ label: muttsSection.title });
                }

                if (selectedCategoryId) {
                  const cat = CATALOG_TREE.find(c => c.id === selectedCategoryId);
                  if (cat) {
                    crumbs.push({
                      label: cat.labelKey ? t(cat.labelKey) !== cat.labelKey ? t(cat.labelKey) : cat.label : cat.label,
                      onClick: selectedSubCategoryId || selectedBookId ? () => {
                        setSelectedSubCategoryId(null);
                        setSelectedBookId(null);
                        setSelectedVerseId(null);
                        setSelectedContent("");
                        setShowTranslationPanel(false);
                        setSelectedAuthor(null);
                        setNavigateToVerse(null);
                        setCurrentVerseNumber(1);
                        setVerseBreadcrumb(null);
                      } : undefined,
                    });
                  }
                  if (selectedSubCategoryId) {
                    const sub = cat?.children?.find(s => s.id === selectedSubCategoryId);
                    if (sub) {
                      crumbs.push({
                        label: sub.labelKey ? t(sub.labelKey) !== sub.labelKey ? t(sub.labelKey) : sub.label : sub.label,
                        onClick: selectedBookId ? () => {
                          setSelectedBookId(null);
                          setSelectedVerseId(null);
                          setSelectedContent("");
                          setShowTranslationPanel(false);
                          setSelectedAuthor(null);
                          setNavigateToVerse(null);
                          setCurrentVerseNumber(1);
                          setVerseBreadcrumb(null);
                        } : undefined,
                      });
                    }
                  }
                } else if (showLibraryCatalog) {
                  // "Browse Library" returns to the catalog root (keeps the catalog
                  // open) rather than going all the way Home. When nothing deeper is
                  // selected it IS the current page, so it renders non-clickable.
                  crumbs.push({
                    label: t("browseTheLibrary"),
                    onClick: selectedBookId ? () => {
                      setSelectedBookId(null);
                      setSelectedVerseId(null);
                      setSelectedContent("");
                      setShowTranslationPanel(false);
                      setSelectedAuthor(null);
                      setNavigateToVerse(null);
                      setCurrentVerseNumber(1);
                      setVerseBreadcrumb(null);
                      setSelectedCategoryId(null);
                      setSelectedSubCategoryId(null);
                      setShowLibraryCatalog(true);
                      setLocation("/");
                    } : undefined,
                  });
                }

                if (selectedBookId) {
                  const selectedBook = allBooks?.find(b => b.id === selectedBookId);
                  if (!selectedCategoryId && selectedBook) {
                    const bookPath = findBookPath(selectedBook);
                    if (bookPath) {
                      const cat = CATALOG_TREE.find(c => c.id === bookPath.categoryId);
                      if (cat) {
                        crumbs.push({
                          label: cat.labelKey ? t(cat.labelKey) !== cat.labelKey ? t(cat.labelKey) : cat.label : cat.label,
                          onClick: () => {
                            setSelectedBookId(null);
                            setSelectedVerseId(null);
                            setSelectedContent("");
                            setShowTranslationPanel(false);
                            setSelectedAuthor(null);
                            setNavigateToVerse(null);
                            setCurrentVerseNumber(1);
                            setVerseBreadcrumb(null);
                            setSelectedCategoryId(bookPath.categoryId);
                            setSelectedSubCategoryId(null);
                            setShowLibraryCatalog(false);
                            setLocation("/");
                          },
                        });
                        if (bookPath.subCategoryId && cat.children) {
                          const sub = cat.children.find(s => s.id === bookPath.subCategoryId);
                          // A single-book subcategory (e.g. "Bhagavad Gita" → the one
                          // Srimad Bhagavad Gita text, or "Brahma Sutra" → Brahmasūtra)
                          // resolves to the same landing as the book itself, so showing
                          // both reads as a duplicate. Skip the subcategory crumb in that
                          // case; keep it when the subcategory holds many texts (e.g.
                          // "Upanishad"), where it's a genuinely distinct list page.
                          const subBookCount = sub
                            ? (allBooks ?? []).filter(b => findBookPath(b)?.subCategoryId === sub.id).length
                            : 0;
                          if (sub && subBookCount !== 1) {
                            crumbs.push({
                              label: sub.labelKey ? t(sub.labelKey) !== sub.labelKey ? t(sub.labelKey) : sub.label : sub.label,
                              onClick: () => {
                                setSelectedBookId(null);
                                setSelectedVerseId(null);
                                setSelectedContent("");
                                setShowTranslationPanel(false);
                                setSelectedAuthor(null);
                                setNavigateToVerse(null);
                                setCurrentVerseNumber(1);
                                setVerseBreadcrumb(null);
                                setSelectedCategoryId(bookPath.categoryId);
                                setSelectedSubCategoryId(bookPath.subCategoryId);
                                setShowLibraryCatalog(false);
                                setLocation("/");
                              },
                            });
                          }
                        }
                      }
                    }
                  }

                  const bookTitle = verseBreadcrumb?.bookTitle || selectedBook?.title || "";
                  if (bookTitle) {
                    crumbs.push({
                      label: bookTitle,
                      onClick: verseBreadcrumb ? handleShowCoverPage : undefined,
                    });
                  }

                  if (verseBreadcrumb) {
                    // One crumb per section level, skipping a level that just
                    // repeats the title of the one above it.
                    verseBreadcrumb.sections.forEach((section, i) => {
                      if (!section.title) return;
                      if (i > 0 && section.title === verseBreadcrumb.sections[i - 1].title) return;
                      crumbs.push({
                        label: section.title,
                        onClick: () => handleSelectSection(section.path),
                      });
                    });
                    if (verseBreadcrumb.verseLabel) {
                      crumbs.push({ label: verseBreadcrumb.verseLabel });
                    }
                  }
                } else if (coverBook) {
                  crumbs.push({ label: coverBook.title });
                }

                // Collapse an adjacent duplicate label. A single-book subcategory
                // (e.g. the "Brahma Sutra" subcategory holding only "Brahmasūtra")
                // otherwise renders the same name twice in a row. Drop the earlier
                // (subcategory) crumb and keep the more specific book/current one.
                const normCrumb = (s: string) =>
                  s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
                const dedupedCrumbs = crumbs.filter((crumb, idx) => {
                  const next = crumbs[idx + 1];
                  return !(next && normCrumb(crumb.label) === normCrumb(next.label));
                });

                return dedupedCrumbs.map((crumb, idx) => (
                  <span key={idx} className="flex items-center gap-1 shrink-0">
                    {idx > 0 && <ChevronRight className="h-3 w-3 text-muted-foreground/40 shrink-0" />}
                    {crumb.onClick ? (
                      <button
                        onClick={crumb.onClick}
                        className="text-xs text-muted-foreground hover:text-primary cursor-pointer transition-colors bg-transparent border-none p-0 whitespace-nowrap"
                        data-testid={`breadcrumb-part-${idx}`}
                      >
                        {crumb.label}
                      </button>
                    ) : (
                      <span
                        className="text-xs text-foreground/80 font-medium whitespace-nowrap"
                        data-testid={`breadcrumb-part-${idx}`}
                      >
                        {crumb.label}
                      </span>
                    )}
                  </span>
                ));
              })()}
            </nav>

            <div className="flex items-center gap-1 shrink-0">
              {!isHomeScreen && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-8 gap-1.5 mr-1 border-primary/40 text-primary hover:bg-primary/5 hover:text-primary"
                  onClick={() => setShowMyLibrary(true)}
                  data-testid="button-my-library"
                >
                  <span className="hidden sm:inline">{t("myLibrary")}</span>
                  <Menu className="h-4 w-4" />
                </Button>
              )}
              <div
                className="flex items-center h-8 rounded-md border border-border/60"
                data-testid="font-size-control"
                title={t("fontSize")}
              >
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-7 rounded-none rounded-l-md"
                  onClick={() => handleFontScaleChange(fontScale - FONT_SCALE_STEP)}
                  disabled={fontScale <= MIN_FONT_SCALE}
                  aria-label={t("decreaseFontSize")}
                  title={t("decreaseFontSize")}
                  data-testid="button-font-decrease"
                >
                  <Minus className="h-3.5 w-3.5 text-muted-foreground" />
                </Button>
                <span className="w-9 text-center text-[11px] leading-none tabular-nums text-muted-foreground select-none">
                  {Math.round(fontScale * 100)}%
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-8 w-7 rounded-none rounded-r-md"
                  onClick={() => handleFontScaleChange(fontScale + FONT_SCALE_STEP)}
                  disabled={fontScale >= MAX_FONT_SCALE}
                  aria-label={t("increaseFontSize")}
                  title={t("increaseFontSize")}
                  data-testid="button-font-increase"
                >
                  <Plus className="h-3.5 w-3.5 text-muted-foreground" />
                </Button>
              </div>
              <Popover open={langSearchOpen} onOpenChange={(open) => { setLangSearchOpen(open); if (!open) setLangSearchQuery(""); }}>
                <PopoverTrigger asChild>
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    data-testid="select-header-language"
                  >
                    <Globe className="h-4 w-4 text-muted-foreground" />
                  </Button>
                </PopoverTrigger>
                <PopoverContent className="w-48 p-0" align="end">
                  <div className="flex items-center gap-2 px-3 py-2 border-b">
                    <Search className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                    <input
                      className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                      placeholder="Search..."
                      value={langSearchQuery}
                      onChange={(e) => setLangSearchQuery(e.target.value)}
                      autoFocus
                      data-testid="input-language-search"
                    />
                  </div>
                  <div className="py-1 max-h-[200px] overflow-y-auto">
                    {filteredHeaderLanguages.length === 0 ? (
                      <div className="px-3 py-2 text-xs text-muted-foreground">No results</div>
                    ) : (
                      filteredHeaderLanguages.map((lang) => (
                        <button
                          key={lang.code}
                          className="flex items-center gap-2 w-full px-3 py-1.5 text-sm hover-elevate cursor-pointer"
                          onClick={() => {
                            handleGlobalLanguageChange(lang.code);
                            setLangSearchOpen(false);
                            setLangSearchQuery("");
                          }}
                          data-testid={`option-header-lang-${lang.code}`}
                        >
                          <Check className={`h-3.5 w-3.5 shrink-0 ${(selectedCommentaryLanguage || "english") === lang.code ? "opacity-100" : "opacity-0"}`} />
                          <span>{lang.name}</span>
                        </button>
                      ))
                    )}
                  </div>
                </PopoverContent>
              </Popover>
              <ThemeToggle />
              {!authLoading && (
                isLoggedIn && user ? (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={async () => {
                      await fetch("/api/auth/logout", { method: "POST", credentials: "include" });
                      queryClient.setQueryData(["/api/auth/user"], null);
                    }}
                    data-testid="button-logout"
                    title={t("logOut")}
                  >
                    <LogOut className="h-4 w-4 text-muted-foreground" />
                  </Button>
                ) : (
                  <Button
                    variant="ghost"
                    size="icon"
                    className="h-8 w-8"
                    onClick={() => { setLocation("/auth"); }}
                    data-testid="button-login"
                    title={t("logIn")}
                  >
                    <LogIn className="h-4 w-4 text-muted-foreground" />
                  </Button>
                )
              )}
            </div>
            </div>
          </header>
          <main className="flex flex-1 min-h-0 overflow-hidden">
            {isMuttsUrl ? (
              <Suspense fallback={<ScreenFallback />}>
                <MuttsPage
                  sectionId={muttsSectionFromUrl}
                  muttId={muttFromUrl}
                  onNavigate={(path, opts) => setLocation(path, opts)}
                  onBack={handleGoHome}
                  onBrowseLibrary={() => { handleGoHome(); setShowLibraryCatalog(true); }}
                  languageCode={selectedCommentaryLanguage}
                />
              </Suspense>
            ) : selectedBookId ? (
              <>
                {!isMobile && readerChapters.length > 0 && !readerNavCollapsed && (
                  <div className="w-72 xl:w-80 shrink-0 h-full" data-testid="reader-nav-sidebar-wrapper">
                    <ReaderNavSidebar
                      bookId={selectedBookId}
                      bookTitle={selectedBook?.title || ""}
                      chapters={readerChapters}
                      currentVerseNumber={currentVerseNumber}
                      chapterViewPath={chapterViewPath}
                      onSelectVerse={handleReaderNavSelectVerse}
                      onSelectBook={handleBookSelect}
                      onShowCover={handleShowReaderCover}
                      onOpenAcharya={handleOpenAcharya}
                    />
                  </div>
                )}
                <div className="flex flex-1 flex-col min-w-0 min-h-0 h-full overflow-hidden">
                <Suspense fallback={<ScreenFallback />}>
                <BookReader
                  bookId={selectedBookId}
                  onVerseSelect={handleVerseSelect}
                  selectedVerseId={selectedVerseId}
                  selectedAuthor={selectedAuthor}
                  selectedCommentaryLanguage={selectedCommentaryLanguage}
                  onAuthorChange={setSelectedAuthor}
                  navigateToVerse={navigateToVerse}
                  onVerseChange={handleVerseChange}
                  onBreadcrumbChange={setVerseBreadcrumb}
                  chapterViewPath={chapterViewPath}
                  onExitChapterView={(verseNum) => {
                    const targetVerse = verseNum ?? currentVerseNumber;
                    setChapterViewPath(null);
                    setCurrentVerseNumber(targetVerse);
                    setNavigateToVerse(targetVerse);
                    if (selectedBookId) {
                      const slug = getBookSlug(selectedBookId);
                      if (slug) {
                        setLocation(`/${slug}/${targetVerse}`);
                      }
                    }
                  }}
                  onSelectSection={handleSelectSection}
                  onShowCoverPage={handleShowCoverPage}
                  showCoverSignal={readerCoverSignal}
                />
                </Suspense>
                </div>
              </>
            ) : selectedCategoryId && selectedSubCategoryId ? (
              <SubCategoryDetailView
                categoryId={selectedCategoryId}
                subCategoryId={selectedSubCategoryId}
                books={allBooks || []}
                onSelectBook={handleBookSelect}
                onSelectChapter={handleLandingSelectChapter}
                onSelectPart={handleLandingSelectPart}
                onSelectVerse={handleLandingSelectVerse}
                onGoBack={() => {
                  setSelectedSubCategoryId(null);
                }}
                languageCode={selectedCommentaryLanguage}
                onCoverBookChange={setCoverBook}
                onOpenAcharya={handleOpenAcharya}
              />
            ) : selectedCategoryId ? (
              <CategoryDetailView
                categoryId={selectedCategoryId}
                books={allBooks || []}
                onSelectBook={handleBookSelect}
                onSelectSubCategory={(catId, subCatId) => {
                  setSelectedSubCategoryId(subCatId);
                }}
                onGoBack={() => {
                  setSelectedCategoryId(null);
                  setShowLibraryCatalog(true);
                }}
                languageCode={selectedCommentaryLanguage}
              />
            ) : showAcharyas ? (
              <Suspense fallback={<ScreenFallback />}>
                <AcharyasPage
                  slug={selectedAcharyaSlug}
                  onSelectAcharya={(slug) => setSelectedAcharyaSlug(slug)}
                  onSelectGrantha={(bookId) => {
                    setShowAcharyas(false);
                    setSelectedAcharyaSlug(null);
                    handleBookSelect(bookId);
                  }}
                  onBack={() => {
                    if (selectedAcharyaSlug) setSelectedAcharyaSlug(null);
                    else setShowAcharyas(false);
                  }}
                  languageCode={selectedCommentaryLanguage}
                />
              </Suspense>
            ) : showLibraryCatalog ? (
              <LibraryCatalogView
                books={allBooks || []}
                onSelectBook={handleBookSelect}
                onSelectCategory={(categoryId) => {
                  setSelectedCategoryId(categoryId);
                }}
                onSelectSubCategory={(categoryId, subCategoryId) => {
                  setSelectedCategoryId(categoryId);
                  setSelectedSubCategoryId(subCategoryId);
                }}
                onGoBack={() => setShowLibraryCatalog(false)}
                languageCode={selectedCommentaryLanguage}
              />
            ) : (
              <WelcomeScreen
                books={allBooks || []}
                onSelectBook={handleBookSelect}
                onSelectVerse={handleReaderNavSelectVerse}
                onSelectChapter={handleLandingSelectChapter}
                onBrowseLibrary={() => setShowLibraryCatalog(true)}
                onSelectSubCategory={(categoryId, subCategoryId) => {
                  setSelectedCategoryId(categoryId);
                  setSelectedSubCategoryId(subCategoryId);
                }}
                onOpenAcharya={handleOpenAcharya}
                onOpenMutts={handleOpenMutts}
                languageCode={selectedCommentaryLanguage}
              />
            )}
          </main>
        </div>
        {isLoggedIn && user && (
          <PreferencesDialog
            open={showPreferences}
            onOpenChange={setShowPreferences}
            user={user}
            currentLanguage={selectedCommentaryLanguage}
            currentAuthor={selectedAuthor}
            onLanguageChange={handleGlobalLanguageChange}
            onAuthorChange={setSelectedAuthor}
            languageCode={selectedCommentaryLanguage}
          />
        )}
        <MyLibraryPanel
          open={showMyLibrary}
          onOpenChange={setShowMyLibrary}
          allBooks={allBooks}
          isAuthenticated={isLoggedIn}
          languageCode={selectedCommentaryLanguage}
          onResume={(entry) => handleLandingSelectVerse(entry.bookId, entry.verseNumber)}
          onOpenBookmark={(entry) => {
            if (entry.bookId && typeof entry.verseNumber === "number") {
              handleLandingSelectVerse(entry.bookId, entry.verseNumber);
            }
          }}
          onBrowse={() => setShowLibraryCatalog(true)}
          onOpenSettings={() => {
            if (isLoggedIn && user) setShowPreferences(true);
            else setLocation("/auth");
          }}
        />
      </div>
  );
}

function HomePage() {
  return <HomePageContent />;
}

/** Minimal, theme-aware fallback shown while a code-split screen streams in. */
function ScreenFallback() {
  return (
    <div className="flex h-full w-full items-center justify-center py-24" aria-busy="true">
      <div className="h-7 w-7 animate-spin rounded-full border-2 border-primary/30 border-t-primary" />
    </div>
  );
}

function Router() {
  return (
    <Suspense fallback={<ScreenFallback />}>
      <Switch>
        <Route path="/" component={HomePage} />
        <Route path="/auth" component={AuthPage} />
        <Route path="/translate" component={TranslatePage} />
        {/* Mutt system: /mutts, /mutts/<section>, /mutts/<section>/<mutt>. */}
        <Route path="/mutts" component={HomePage} />
        <Route path="/mutts/*" component={HomePage} />
        <Route path="/:bookSlug" component={HomePage} />
        {/* One segment per section level, so deeply nested granthas (e.g.
            Adhyāya › Pāda › Sūtra) get a URL for every level. */}
        <Route path="/:bookSlug/chapter/*" component={HomePage} />
        <Route path="/:bookSlug/:verseNumber" component={HomePage} />
        <Route component={NotFound} />
      </Switch>
    </Suspense>
  );
}

function App() {
  return (
    <ThemeProvider>
      <QueryClientProvider client={queryClient}>
        <TooltipProvider>
          <Toaster />
          <Router />
        </TooltipProvider>
      </QueryClientProvider>
    </ThemeProvider>
  );
}

export default App;
