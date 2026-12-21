(() => {
  const URLS = {
    winSetup: 'https://34-141-114-133.sslip.io/downloads/HAINBUCH-Technical-Advisor-Setup.exe',
    winMsi: 'https://34-141-114-133.sslip.io/downloads/HAINBUCH-Technical-Advisor.msi',
    macDmg: 'https://34-141-114-133.sslip.io/downloads/HAINBUCH-Technical-Advisor.dmg',
    linuxAppImage: 'https://34-141-114-133.sslip.io/downloads/HAINBUCH-Technical-Advisor.AppImage',
    linuxDeb: 'https://34-141-114-133.sslip.io/downloads/HAINBUCH-Technical-Advisor.deb',
    android: 'https://34-141-114-133.sslip.io/downloads/HAINBUCH-Technical-Advisor.apk',
    web: '/'
  };

  const I18N = {
    de: {
      navTitle: 'App Downloads',
      navOpen: 'Web-App öffnen →',
      livePill: 'v2.1.1 · Native Desktop (Rust/Tauri) & Mobile · 24/7 Cloud Live',
      heroSub: 'Installieren Sie Fred direkt auf Windows, Mac, Linux, Android oder iPhone – für blitzschnelle Spannmittel-Empfehlungen, Zerspanungsdaten und Voice Live.',
      allPlatforms: 'Alle Plattformen ↓',
      metaUpdates: '· System-Tray · Strg+Alt+F · Immer im Vordergrund · Echte Pushs',
      showcaseDesc: 'Spanntechnik & Zerspanung auf Abruf',
      statProducts: 'Shop-Artikel',
      statVoice: 'Live-Sprache',
      statCloud: 'Cloud Frankfurt',
      deskKicker: 'Desktop Software',
      deskTitle: 'Windows, macOS & Linux',
      mobKicker: 'Mobile App',
      mobTitle: 'Android & iPhone / iPad',
      secNote: 'Alle Versionen nutzen denselben Login & Chat-Verlauf.',
      badgeYourDevice: 'Ihr Gerät',
      badgeSigned: 'Signiert · Android 8+',
      winDesc: 'Ultraleichte native Desktop-App (ohne Adminrechte) mit System-Tray, Strg+Alt+F Schnelltaste, 📌 Immer im Vordergrund, echten Pushs & Voice Live.',
      btnWinSetup: 'Setup-Installer (.exe)',
      btnWinMsi: 'Firmen-IT Paket (.msi)',
      macDesc: 'Native Universal-App für Apple Silicon (M1–M4) & Intel Macs mit Menüleisten-Icon, ⌘+⌥+F Schnelltaste, echten Pushs & Voice Live.',
      btnMacDmg: 'Universal (.dmg)',
      btnMacWeb: 'Oder direkt im Browser',
      linuxDesc: 'Ultraleichtes .deb-Paket (8,3 MB) für Ubuntu/Debian/Mint sowie universelles AppImage inkl. Voice Live & Pushs.',
      androidDesc: 'Echte native App (v2.1.1) mit FCM-Push (auch wenn App zu ist), Zurück-Taste, Haptik-Feedback, Chrome Custom Tabs & Voice Live.',
      btnDownloadApk: 'Android App (.apk)',
      iosDesc: 'Ohne App Store sofort einsatzbereit: In Safari öffnen und direkt als Vollbild-App zum Home-Bildschirm hinzufügen.',
      btnOpenWeb: 'Web-App in Safari öffnen',
      guideTitle: 'Schnellstart-Anleitung',
      wStep1Title: 'Setup ausführen (ohne Admin)',
      wStep1Desc: 'Starten Sie Setup.exe (7,5 MB) – installiert sich in Sekunden sauber ins Startmenü & System-Tray, ganz ohne Adminrechte. Für IT-Rollouts gibt es zusätzlich die .msi.',
      wStep2Title: 'SmartScreen bestätigen',
      wStep2Desc: 'Falls Windows beim ersten Start fragt, klicken Sie auf „Weitere Informationen“ → „Trotzdem ausführen“.',
      wStep3Title: 'Sofort abrufbar (Strg+Alt+F)',
      wStep3Desc: 'Mit Strg+Alt+F holen Sie Fred jederzeit über CAD/CAM nach vorne – per 📌 Pin bleibt das Fenster oben fixiert.',
      mStep1Title: 'DMG öffnen & ziehen',
      mStep1Desc: 'Öffnen Sie die heruntergeladene .dmg-Datei und ziehen Sie HAINBUCH Technical Advisor in den Ordner „Programme“.',
      mStep2Title: 'Erster Start (Gatekeeper)',
      mStep2Desc: 'Falls macOS einen Hinweis zeigt: Systemeinstellungen → Datenschutz & Sicherheit → „Dennoch öffnen“ klicken.',
      mStep3Title: 'Anmelden & Voice Live',
      mStep3Desc: 'Starten Sie die App aus dem Dock oder Launchpad – Mikrofon-Zugriff für Voice Live ist integriert.',
      lStep1Title: 'AppImage oder .deb wählen',
      lStep1Desc: 'Für Ubuntu/Debian/Mint das .deb-Paket laden, für alle anderen Linux-Systeme die universelle .AppImage-Datei.',
      lStep2Title: 'Installieren oder starten',
      lStep2Desc: 'Debian/Ubuntu: sudo apt install ./HAINBUCH-Technical-Advisor.deb · AppImage: chmod +x und Doppelklick.',
      lStep3Title: 'Anmelden & loslegen',
      lStep3Desc: 'Direkt im Anwendungsmenü starten – inklusive Voice-Live-Mikrofon und synchronisiertem Chat-Verlauf.',
      aStep1Title: 'APK herunterladen',
      aStep1Desc: 'Tippen Sie auf „Android App (.apk)“ und öffnen Sie die heruntergeladene Datei über die Benachrichtigungsleiste.',
      aStep2Title: 'Quelle einmalig zulassen',
      aStep2Desc: 'Erlauben Sie beim ersten Mal „Aus dieser Quelle zulassen“ und tippen Sie auf „Installieren“.',
      aStep3Title: 'App starten',
      aStep3Desc: 'Das rote HAINBUCH-Icon erscheint auf Ihrem Startbildschirm – inklusive Mikrofon-Zugriff für Voice Live.',
      iStep1Title: 'In Safari öffnen',
      iStep1Desc: 'Öffnen Sie die Web-App auf Ihrem iPhone oder iPad direkt im Safari-Browser.',
      iStep2Title: 'Teilen-Symbol tippen',
      iStep2Desc: 'Tippen Sie unten in der Leiste auf das Teilen-Symbol (↑) und wählen Sie „Zum Home-Bildschirm“.',
      iStep3Title: 'Wie eine native App nutzen',
      iStep3Desc: 'Tippen Sie auf „Hinzufügen“ – Fred startet fortan im Vollbild ohne Browser-Adressleiste.',
      footerBack: '← Zurück zu Fred (Web-App)',
      ctaWindows: 'Für Windows herunterladen (.exe)',
      ctaMac: 'Für macOS herunterladen (.dmg)',
      ctaLinux: 'Für Linux herunterladen (.deb)',
      ctaAndroid: 'Für Android herunterladen (.apk)',
      ctaIos: 'Auf iPhone / iPad installieren',
      hintWindows: 'Windows x64 · 7,5 MB · Setup.exe & MSI (ohne Admin)',
      hintMac: 'macOS Universal · 18 MB · Apple Silicon & Intel',
      hintLinux: 'Linux x64 · .deb (8,7 MB) & AppImage (84 MB)',
      hintAndroid: 'Android 8+ · 11 MB · Signierte Native APK (v2.1.1)',
      hintIos: 'iOS / iPadOS · Safari PWA · 0 MB'
    },
    en: {
      navTitle: 'App Downloads',
      navOpen: 'Open Web App →',
      livePill: 'v2.1.1 · Native Desktop (Rust/Tauri) & Mobile · 24/7 Cloud Live',
      heroSub: 'Install Fred directly on Windows, Mac, Linux, Android, or iPhone for instant workholding recommendations, machining data, and Voice Live.',
      allPlatforms: 'All platforms ↓',
      metaUpdates: '· System Tray · Ctrl+Alt+F · Always on Top · Real Push',
      showcaseDesc: 'Workholding & machining on demand',
      statProducts: 'Catalog SKUs',
      statVoice: 'Live Voice',
      statCloud: 'Frankfurt Cloud',
      deskKicker: 'Desktop Software',
      deskTitle: 'Windows, macOS & Linux',
      mobKicker: 'Mobile App',
      mobTitle: 'Android & iPhone / iPad',
      secNote: 'All versions share the same login and chat history.',
      badgeYourDevice: 'Your device',
      badgeSigned: 'Signed · Android 8+',
      winDesc: 'Ultra-light native desktop app (no admin rights needed) with System Tray, Ctrl+Alt+F quick shortcut, 📌 Always-on-Top, Real Push & Voice Live.',
      btnWinSetup: 'Setup Installer (.exe)',
      btnWinMsi: 'Enterprise IT Package (.msi)',
      macDesc: 'Native Universal Mac app for Apple Silicon (M1–M4) & Intel Macs with Menu Bar tray, ⌘+⌥+F shortcut, Real Push & Voice Live.',
      btnMacDmg: 'Universal (.dmg)',
      btnMacWeb: 'Or launch in browser',
      linuxDesc: 'Ultra-light .deb package (8.3 MB) for Ubuntu/Debian/Mint plus universal AppImage with Voice Live & Push.',
      androidDesc: 'True native app (v2.1.1) with real background FCM Push, hardware Back button, Haptic feedback, Chrome Custom Tabs & Voice Live.',
      btnDownloadApk: 'Android App (.apk)',
      iosDesc: 'Ready instantly without the App Store: open in Safari and add directly to your Home Screen as a full-screen app.',
      btnOpenWeb: 'Open Web App in Safari',
      guideTitle: 'Quick setup guide',
      wStep1Title: 'Run Setup (no admin needed)',
      wStep1Desc: 'Launch Setup.exe (7.5 MB) — installs cleanly to Start Menu & System Tray in seconds with no admin rights. Use .msi for IT rollouts.',
      wStep2Title: 'Confirm SmartScreen',
      wStep2Desc: 'If Windows prompts on first launch, click “More info” → “Run anyway”.',
      wStep3Title: 'Instant access (Ctrl+Alt+F)',
      wStep3Desc: 'Press Ctrl+Alt+F anytime to pop Fred over CAD/CAM — click 📌 Pin to keep the window on top.',
      mStep1Title: 'Open DMG & drag to Applications',
      mStep1Desc: 'Open the downloaded .dmg file and drag HAINBUCH Technical Advisor into your Applications folder.',
      mStep2Title: 'First launch (Gatekeeper)',
      mStep2Desc: 'If macOS shows a security notice: System Settings → Privacy & Security → click “Open Anyway”.',
      mStep3Title: 'Sign in & Voice Live',
      mStep3Desc: 'Launch from your Dock or Launchpad — Voice Live microphone access is built in.',
      lStep1Title: 'Pick AppImage or .deb',
      lStep1Desc: 'Download .deb for Ubuntu/Debian/Mint, or the universal .AppImage for any other Linux distribution.',
      lStep2Title: 'Install or run directly',
      lStep2Desc: 'Debian/Ubuntu: sudo apt install ./HAINBUCH-Technical-Advisor.deb · AppImage: chmod +x and double-click.',
      lStep3Title: 'Sign in & go',
      lStep3Desc: 'Launch from your desktop menu — with Voice Live microphone support and synced chat history.',
      aStep1Title: 'Download the APK',
      aStep1Desc: 'Tap “Android App (.apk)” and open the downloaded file from your notification shade.',
      aStep2Title: 'Allow source once',
      aStep2Desc: 'Approve “Allow from this source” when prompted, then tap “Install”.',
      aStep3Title: 'Launch the app',
      aStep3Desc: 'The red HAINBUCH icon appears on your home screen with full Voice Live microphone support.',
      iStep1Title: 'Open in Safari',
      iStep1Desc: 'Open the Web App directly in Safari on your iPhone or iPad.',
      iStep2Title: 'Tap the Share icon',
      iStep2Desc: 'Tap Share (↑) in the bottom toolbar and choose “Add to Home Screen”.',
      iStep3Title: 'Use like a native app',
      iStep3Desc: 'Tap “Add” — Fred now launches full-screen from your Home Screen without browser bars.',
      footerBack: '← Back to Fred (Web App)',
      ctaWindows: 'Download for Windows (.exe)',
      ctaMac: 'Download for macOS (.dmg)',
      ctaLinux: 'Download for Linux (.deb)',
      ctaAndroid: 'Download for Android (.apk)',
      ctaIos: 'Install on iPhone / iPad',
      hintWindows: 'Windows x64 · 7.5 MB · Setup.exe & MSI (no admin)',
      hintMac: 'macOS Universal · 18 MB · Apple Silicon & Intel',
      hintLinux: 'Linux x64 · .deb (8.7 MB) & AppImage (84 MB)',
      hintAndroid: 'Android 8+ · 11 MB · Signed Native APK (v2.1.1)',
      hintIos: 'iOS / iPadOS · Safari PWA · 0 MB'
    }
  };

  function detectOS() {
    const ua = navigator.userAgent || '';
    const platform = navigator.platform || '';
    if (/Android/i.test(ua)) return 'android';
    if (/iPhone|iPad|iPod/i.test(ua) || (platform === 'MacIntel' && navigator.maxTouchPoints > 1)) return 'ios';
    if (/Win/i.test(ua) || /Win/i.test(platform)) return 'windows';
    if (/Linux|X11/i.test(ua) || /Linux/i.test(platform)) return 'linux';
    if (/Mac/i.test(ua) || /Mac/i.test(platform)) return 'mac';
    return 'windows';
  }

  const os = detectOS();
  let lang = 'de';
  try {
    const saved = localStorage.getItem('hainbuch_dl_lang');
    if (saved === 'de' || saved === 'en') {
      lang = saved;
    } else if (navigator.language && !navigator.language.toLowerCase().startsWith('de')) {
      lang = 'en';
    }
  } catch (_) {}

  function setTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.tab === tabName);
    });
    document.querySelectorAll('.steps-grid').forEach((panel) => {
      panel.classList.toggle('active', panel.dataset.panel === tabName);
    });
  }

  function applyPrimaryCTA() {
    const t = I18N[lang];
    const cta = document.getElementById('primary-cta');
    const label = document.getElementById('primary-cta-label');
    const hint = document.getElementById('detected-os-hint');
    if (!cta || !label || !hint) return;

    cta.removeAttribute('download');
    if (os === 'android') {
      cta.href = URLS.android;
      cta.setAttribute('download', '');
      label.textContent = t.ctaAndroid;
      hint.textContent = t.hintAndroid;
    } else if (os === 'linux') {
      cta.href = URLS.linuxDeb;
      cta.setAttribute('download', '');
      label.textContent = t.ctaLinux;
      hint.textContent = t.hintLinux;
    } else if (os === 'ios') {
      cta.href = '#guide';
      label.textContent = t.ctaIos;
      hint.textContent = t.hintIos;
    } else if (os === 'mac') {
      cta.href = URLS.macDmg;
      cta.setAttribute('download', '');
      label.textContent = t.ctaMac;
      hint.textContent = t.hintMac;
    } else {
      cta.href = URLS.winSetup;
      cta.setAttribute('download', '');
      label.textContent = t.ctaWindows;
      hint.textContent = t.hintWindows;
    }
  }

  function applyLanguage(newLang) {
    lang = newLang === 'en' ? 'en' : 'de';
    document.documentElement.lang = lang;
    try { localStorage.setItem('hainbuch_dl_lang', lang); } catch (_) {}

    const t = I18N[lang];
    document.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key && t[key]) el.textContent = t[key];
    });
    document.querySelectorAll('.lang-btn').forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.lang === lang);
    });
    applyPrimaryCTA();
  }

  document.querySelectorAll('.card[data-platform]').forEach((card) => {
    card.classList.toggle('is-recommended', card.dataset.platform === os);
  });
  setTab(['windows', 'mac', 'linux', 'android', 'ios'].includes(os) ? os : 'windows');

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => setTab(btn.dataset.tab));
  });
  document.querySelectorAll('.lang-btn').forEach((btn) => {
    btn.addEventListener('click', () => applyLanguage(btn.dataset.lang));
  });

  applyLanguage(lang);
})();
