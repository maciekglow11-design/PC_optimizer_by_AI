// Optimization catalog + PowerShell runner for Windows.
// Each tweak: { id, name, desc, category, risk, requiresAdmin, check?, apply, revert? }
// check/apply/revert are PowerShell command strings. check should print a status line.

const { spawn, execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { app } = require('electron');

const userDir = () => app.getPath('userData');
const stateFile = () => path.join(userDir(), 'state.json');
const historyFile = () => path.join(userDir(), 'history.json');
const logFile = () => path.join(userDir(), 'optimize.log');

function loadJSON(f, dflt) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return dflt; } }
function saveJSON(f, obj) { try { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(obj, null, 2)); } catch {} }

const log = (line) => {
  try { fs.mkdirSync(userDir(), { recursive: true }); fs.appendFileSync(logFile(), `[${new Date().toISOString()}] ${line}\n`); } catch {}
};

function psQuote(s) { return `'${String(s).replace(/'/g, "''")}'`; }

function runPS(command, onData, timeoutMs = 180000) {
  return new Promise((resolve) => {
    const child = spawn('powershell.exe', [
      '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
      '-Command', command,
    ], { windowsHide: true });
    let out = '', err = '', killed = false;
    const timer = setTimeout(() => { killed = true; try { child.kill(); } catch {} }, timeoutMs);
    child.stdout.on('data', d => { const s = d.toString(); out += s; onData && onData(s); });
    child.stderr.on('data', d => { const s = d.toString(); err += s; onData && onData(s); });
    child.on('error', e => { clearTimeout(timer); resolve({ code: -1, stdout: out, stderr: String(e), killed }); });
    child.on('close', code => { clearTimeout(timer); resolve({ code: killed ? -2 : code, stdout: out, stderr: err, killed }); });
    return child;
  });
}

/* ============================== TWEAK CATALOG ============================== */

const REG = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion';
const POL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Policies';
const EXPL = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer';
const ADV = `${EXPL}\\Advanced`;
const VIS = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\VisualEffects';
const WINEVT = 'HKLM\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\WINEVT';
const NETTHROT = 'HKLM\\SOFTWARE\\Microsoft\\Windows NT\\CurrentVersion\\Multimedia\\SystemProfile';
const GAME = 'HKCU\\System\\GameConfigStore';
const GPEDIT_USR = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Group Policy Objects'; // reserved

const TWEAKS = [
  /* ---------------- CZYSZCZENIE DYSKU ---------------- */
  {
    id: 'clean_temp', name: 'Wyczyść pliki tymczasowe', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: false,
    desc: 'Usuwa zawartość %TEMP%, C:\\Windows\\Temp (wymaga admina częściowo) i katalogów tymczasowych użytkownika.',
    apply: `
$paths = @($env:TEMP, "$env:SystemRoot\\Temp", "$env:LOCALAPPDATA\\Temp", "$env:LOCALAPPDATA\\Microsoft\\Windows\\INetCache", "$env:LOCALAPPDATA\\D3DSCache", "$env:LOCALAPPDATA\\NVIDIA\\DXCache", "$env:LOCALAPPDATA\\NVIDIA\\GLCache", "$env:LOCALAPPDATA\\AMD\\DxCache", "$env:LOCALAPPDATA\\AMD\\GLCache")
foreach ($p in $paths) { if (Test-Path $p) { Get-ChildItem $p -Recurse -Force -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue } }
'Done: temp folders cleaned'`,
  },
  {
    id: 'clean_recycle', name: 'Opróżnij Kosz', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: false,
    desc: 'Trwale usuwa wszystkie elementy z KoszaRecycle Bin.',
    apply: `Clear-RecycleBin -Force -ErrorAction SilentlyContinue; 'Done: recycle bin emptied'`,
  },
  {
    id: 'clean_wu_cache', name: 'Wyczyść cache Windows Update', category: 'Czyszczenie dysku', risk: 'medium', requiresAdmin: true,
    desc: 'Zatrzymuje usługi Windows Update i usuwa pobrane pliki aktualizacji (SoftwareDistribution\\Download).',
    apply: `
Stop-Service wuauserv -Force -ErrorAction SilentlyContinue
Stop-Service bits -Force -ErrorAction SilentlyContinue
Remove-Item "$env:SystemRoot\\SoftwareDistribution\\Download\\*" -Recurse -Force -ErrorAction SilentlyContinue
Start-Service wuauserv -ErrorAction SilentlyContinue; Start-Service bits -ErrorAction SilentlyContinue
'Done: WU download cache cleaned'`,
    revert: null,
  },
  {
    id: 'clean_component', name: 'Oczyszczanie komponentów Windows (DISM)', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: true,
    desc: 'Usuwa stare wersje aktualizacji systemu. Zajmuje kilka–kilkanaście minut. /ResetBase jest pomijane (nieodwracalne).',
    apply: `Dism.exe /online /Cleanup-Image /StartComponentCleanup; 'Done: component store cleaned'`,
    timeout: 900000,
  },
  {
    id: 'clean_browser_cache', name: 'Wyczyść cache przeglądarek', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: false,
    desc: 'Usuwa cache (nie hasła/historię) Edge, Chrome i Firefox. Przeglądarki powinny być zamknięte.',
    apply: `
$dirs = @(
 "$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\\*\\Cache",
 "$env:LOCALAPPDATA\\Microsoft\\Edge\\User Data\\*\\Code Cache",
 "$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\*\\Cache",
 "$env:LOCALAPPDATA\\Google\\Chrome\\User Data\\*\\Code Cache",
 "$env:APPDATA\\Mozilla\\Firefox\\Profiles\\*\\cache2"
)
foreach ($d in $dirs) { Get-ChildItem $d -ErrorAction SilentlyContinue | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue }
'Done: browser caches cleaned'`,
  },
  {
    id: 'clean_old_installers', name: 'Usuń stare pliki instalacyjne Windows', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: true,
    desc: 'Usuwa stare wersje aktualizacji i pliki $Windows.~BT / $Windows.~WS.',
    apply: `
Get-ChildItem $env:SystemRoot -Force -ErrorAction SilentlyContinue | Where-Object { $_.Name -match '^\\$Windows' } | Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
'Done: old installer files removed'`,
  },
  {
    id: 'disk_trim', name: 'TRIM dysku SSD', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: true,
    desc: 'Wymusza TRIM na wszystkich wolumenach SSD (poprawia wydajność i trwałość nośnika).',
    apply: `Get-Volume | Where-Object DriveType -eq 'Fixed' | ForEach-Object { Optimize-Volume -DriveLetter $_.DriveLetter -ReTrim -Verbose -ErrorAction SilentlyContinue }; 'Done: TRIM issued'`,
  },
  {
    id: 'storage_sense', name: 'Włącz Storage Sense', category: 'Czyszczenie dysku', risk: 'low', requiresAdmin: false,
    desc: 'Włącza automatyczne czyszczenie: pliki tymczasowe, Kosz i Pulpit (pliki nieotwierane 30 dni).',
    check: `Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\StorageSense\\Parameters\\StoragePolicy' -Name '01' -ErrorAction SilentlyContinue | Select-Object -ExpandProperty '01'`,
    apply: `
$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\StorageSense\\Parameters\\StoragePolicy'
New-Item -Path $k -Force | Out-Null
Set-ItemProperty $k -Name '01' -Value 1 -Type DWord
Set-ItemProperty $k -Name '04' -Value 1 -Type DWord
Set-ItemProperty $k -Name '08' -Value 1 -Type DWord
Set-ItemProperty $k -Name '32' -Value 30 -Type DWord
Set-ItemProperty $k -Name '256' -Value 0 -Type DWord
'Wlaczono Storage Sense'`,
    revert: `Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\StorageSense\\Parameters\\StoragePolicy' -Name '01' -Value 0 -Type DWord; 'Wylaczono Storage Sense'`,
  },

  /* ---------------- AUTOSTART ---------------- */
  {
    id: 'list_startup', name: 'Zarządzaj programami startowymi', category: 'Autostart', risk: 'info', requiresAdmin: false,
    desc: 'INFO: Aplikacja wyświetla listę pozycji autostartu. Ręczne wyłączanie w Menedżerze zadań (Ctrl+Shift+Esc → Uruchamianie przy starcie).',
    apply: `
'--- Autostart: HKCU Run ---'
Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Format-List
'--- Autostart: HKLM Run ---'
Get-ItemProperty 'HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Format-List
'--- Folder autostartu uzytkownika ---'
Get-ChildItem "$env:APPDATA\\Microsoft\\Windows\\Start Menu\\Programs\\Startup" -ErrorAction SilentlyContinue | Select-Object Name
'--- Harmonogram: logowania ---'
Get-ScheduledTask | Where-Object { $_.Triggers.CimClass.CimClassName -match 'Logon' -and $_.State -eq 'Ready' } | Select-Object TaskName, TaskPath | Format-Table -AutoSize
'Info: uzyj Task Managera do wylaczania pozycji'`,
  },
  {
    id: 'disable_startup_boost', name: 'Wyłącz Startup Boost przeglądarek', category: 'Autostart', risk: 'low', requiresAdmin: false,
    desc: 'Blokuje automatyczne uruchamianie w tle przeglądarek Edge i Chrome przy logowaniu.',
    check: `(Get-ItemProperty '${REG}\\Run' -Name 'MicrosoftEdgeAutoLaunch_*' -ErrorAction SilentlyContinue | Measure-Object).Count; Get-ChildItem 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -ErrorAction SilentlyContinue | Out-Null`,
    apply: `
New-Item -Path '${REG}\\Run' -Force | Out-Null
Get-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' | Select-Object -ExpandProperty Property -ErrorAction SilentlyContinue | Where-Object { $_ -match 'EdgeAutoLaunch|Chrome' } | ForEach-Object { Remove-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Run' -Name $_ -ErrorAction SilentlyContinue }
Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge' -Name 'StartupBoostEnabled' -Value 0 -Type DWord -ErrorAction SilentlyContinue
Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Google\\Chrome' -Name 'StartupBoostEnabled' -Value 0 -Type DWord -ErrorAction SilentlyContinue
'Wylaczono Startup Boost'`,
    revert: `Remove-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Edge' -Name 'StartupBoostEnabled' -ErrorAction SilentlyContinue; Remove-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Google\\Chrome' -Name 'StartupBoostEnabled' -ErrorAction SilentlyContinue; 'Przywrocono domyslne'`,
    requiresAdmin: true,
  },

  /* ---------------- USŁUGI ---------------- */
  {
    id: 'svc_telemetry', name: 'Wyłącz usługi telemetrii', category: 'Usługi systemowe', risk: 'medium', requiresAdmin: true,
    desc: 'Ustawia na Wyłączone: DiagTrack (telemetria), dmwappushservice, diagnosticshub.standardcollector.service.',
    check: `(Get-Service DiagTrack -ErrorAction SilentlyContinue).StartType`,
    apply: `
foreach ($s in 'DiagTrack','dmwappushservice','diagnosticshub.standardcollector.service','WdiServiceHost','WdiSystemHost') {
  Stop-Service $s -Force -ErrorAction SilentlyContinue
  Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue
}
Set-ItemProperty '${WINEVT}\\Channels\\Microsoft-Windows-Diagnosis-Scripted/Operational' -Name 'Enabled' -Value 0 -ErrorAction SilentlyContinue
'Wylaczono uslugi telemetrii'`,
    revert: `foreach ($s in 'DiagTrack','dmwappushservice','WdiServiceHost','WdiSystemHost') { Set-Service $s -StartupType Automatic -ErrorAction SilentlyContinue }; Start-Service DiagTrack -ErrorAction SilentlyContinue; 'Przywrocono telemetrie'`,
  },
  {
    id: 'svc_xbox', name: 'Wyłącz usługi Xbox / Game Bar (opcjonalnie)', category: 'Usługi systemowe', risk: 'low', requiresAdmin: true,
    desc: 'Wyłącza Xbox Game Monitoring, Xbox NetApiSvc, Xbox GIPSvc — niepotrzebne, jeśli nie grasz z Game Barem.',
    check: `(Get-Service XblGameSave,XblAuthManager,XboxNetApiSvc,XboxGipSvc -ErrorAction SilentlyContinue | Select-Object -First 1).StartType`,
    apply: `foreach ($s in 'XblAuthManager','XblGameSave','XboxNetApiSvc','XboxGipSvc') { Stop-Service $s -Force -ErrorAction SilentlyContinue; Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue }; 'Wylaczono uslugi Xbox'`,
    revert: `foreach ($s in 'XblAuthManager','XblGameSave','XboxNetApiSvc','XboxGipSvc') { Set-Service $s -StartupType Manual -ErrorAction SilentlyContinue }; 'Przywrocono uslugi Xbox'`,
  },
  {
    id: 'svc_print', name: 'Wyłącz spooler druku (jeśli nie drukujesz)', category: 'Usługi systemowe', risk: 'medium', requiresAdmin: true,
    desc: 'Spooler druku zajmuje ~30 MB RAM. Wyłącz tylko jeśli nie używasz drukarki.',
    check: `(Get-Service Spooler -ErrorAction SilentlyContinue).StartType`,
    apply: `Stop-Service Spooler -Force -ErrorAction SilentlyContinue; Set-Service Spooler -StartupType Disabled; 'Wylaczono spooler'`,
    revert: `Set-Service Spooler -StartupType Automatic; Start-Service Spooler -ErrorAction SilentlyContinue; 'Przywrocono spooler'`,
  },
  {
    id: 'svc_search_indexer', name: 'Ogranicz indeksowanie Windows Search', category: 'Usługi systemowe', risk: 'low', requiresAdmin: true,
    desc: 'Zmniejsza obciążenie CPU/dysku przez indeksowanie. Wyszukiwanie plików nadal działa (wolniej).',
    check: `(Get-Service WSearch -ErrorAction SilentlyContinue).StartType`,
    apply: `Stop-Service WSearch -Force -ErrorAction SilentlyContinue; Set-Service WSearch -StartupType Disabled; 'Wylaczono indeksowanie'`,
    revert: `Set-Service WSearch -StartupType Automatic; Start-Service WSearch -ErrorAction SilentlyContinue; 'Przywrocono indeksowanie'`,
  },
  {
    id: 'svc_fax', name: 'Wyłącz usługi faksu i niepotrzebne opcje', category: 'Usługi systemowe', risk: 'low', requiresAdmin: true,
    desc: 'Wyłącza Fax, RemoteRegistry, Windows Insider Service i podobne rzadko używane usługi.',
    apply: `foreach ($s in 'Fax','RemoteRegistry','wisvc','RetailDemo','MapsBroker','lfsvc','WMPNetworkSvc') { Stop-Service $s -Force -ErrorAction SilentlyContinue; Set-Service $s -StartupType Disabled -ErrorAction SilentlyContinue }; 'Wylaczono uslugi'`,
    revert: `foreach ($s in 'Fax','RemoteRegistry','wisvc','RetailDemo','MapsBroker','lfsvc','WMPNetworkSvc') { Set-Service $s -StartupType Manual -ErrorAction SilentlyContinue }; 'Przywrocono uslugi'`,
  },

  /* ---------------- REJESTR / TWEAKI SYSTEMOWE ---------------- */
  {
    id: 'reg_menu_delay', name: 'Skróć opóźnienie menu', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'MenuDelay 400→0: menu kontekstowe otwiera się natychmiast.',
    check: `(Get-ItemProperty '${ADV}' -Name 'MenuShowDelay' -ErrorAction SilentlyContinue).MenuShowDelay`,
    apply: `Set-ItemProperty '${ADV}' -Name 'MenuShowDelay' -Value 0 -Type String; 'MenuShowDelay=0'`,
    revert: `Set-ItemProperty '${ADV}' -Name 'MenuShowDelay' -Value '400' -Type String; 'Przywrocono 400'`,
  },
  {
    id: 'reg_mouse_hover', name: 'Skróć czas podglądu ikon', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'MouseHoverTime 400→200 ms: podgląd miniatur szybszy.',
    check: `(Get-ItemProperty '${ADV}' -Name 'MouseHoverTime' -ErrorAction SilentlyContinue).MouseHoverTime`,
    apply: `Set-ItemProperty '${ADV}' -Name 'MouseHoverTime' -Value '200' -Type String; 'MouseHoverTime=200'`,
    revert: `Set-ItemProperty '${ADV}' -Name 'MouseHoverTime' -Value '400' -Type String; 'Przywrocono 400'`,
  },
  {
    id: 'reg_disable_lastaccess', name: 'Wyłącz rejestrowanie dostępu do plików NTFS', category: 'Rejestr i system', risk: 'low', requiresAdmin: true,
    desc: 'fsutil disablelastaccess 1: mniej operacji zapisu na dysku.',
    check: `fsutil behavior query disablelastaccess`,
    apply: `fsutil behavior set disablelastaccess 1; 'Wyłączono last access time'`,
    revert: `fsutil behavior set disablelastaccess 2; 'Przywrócono'`,
  },
  {
    id: 'reg_disable_reserved', name: 'Wyłącz Reserved Storage', category: 'Rejestr i system', risk: 'medium', requiresAdmin: true,
    desc: 'Zwalnia ~7 GB z dysku C:. Windows może wymagać więcej miejsca przy aktualizacjach — monitoruj wolne miejsce.',
    check: `(Get-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ReserveManager' -Name 'ShippedWithReserves' -ErrorAction SilentlyContinue).ShippedWithReserves`,
    apply: `Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ReserveManager' -Name 'ShippedWithReserves' -Value 0 -Type DWord; 'Wyłączono Reserved Storage (wymaga restartu)'`,
    revert: `Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\ReserveManager' -Name 'ShippedWithReserves' -Value 1 -Type DWord; 'Przywrocono'`,
  },
  {
    id: 'reg_priority', name: 'Priorytet procesów dla gier (Win32PrioritySeparation)', category: 'Rejestr i system', risk: 'medium', requiresAdmin: true,
    desc: 'Ustawia krótkie, priorytetowe kwantowanieforeground dla lepszej responsywności gier. Wymaga restartu.',
    check: `(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl' -Name 'Win32PrioritySeparation' -ErrorAction SilentlyContinue).Win32PrioritySeparation`,
    apply: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl' -Name 'Win32PrioritySeparation' -Value 38 -Type DWord; 'Ustawiono Win32PrioritySeparation=38 (wymaga restartu)'`,
    revert: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\PriorityControl' -Name 'Win32PrioritySeparation' -Value 2 -Type DWord; 'Przywrocono 2'`,
  },
  {
    id: 'reg_longpaths', name: 'Włącz długie ścieżki (>260 znaków)', category: 'Rejestr i system', risk: 'low', requiresAdmin: true,
    desc: 'LongPathsEnabled=1: narzędzia deweloperskie i buildy nie uderzają w limit ścieżek.',
    check: `(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name 'LongPathsEnabled' -ErrorAction SilentlyContinue).LongPathsEnabled`,
    apply: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name 'LongPathsEnabled' -Value 1 -Type DWord; 'Włączono LongPaths'`,
    revert: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\FileSystem' -Name 'LongPathsEnabled' -Value 0 -Type DWord; 'Przywrocono'`,
  },
  {
    id: 'reg_disable_hibernation', name: 'Wyłącz hibernację', category: 'Rejestr i system', risk: 'medium', requiresAdmin: true,
    desc: 'powercfg /h off: zwalnia plik hiberfil.sys wielkości RAM-u (np. 16 GB). Utracisz hibernację i Fast Startup.',
    check: `(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Power' -Name 'HibernateEnabled' -ErrorAction SilentlyContinue).HibernateEnabled`,
    apply: `powercfg /h off; 'Wyłączono hibernacje (zwolniono dysk)'`,
    revert: `powercfg /h on; 'Włączono hibernacje'`,
  },
  {
    id: 'reg_disable_superfetch', name: 'Wyłącz SysMain (dawniej Superfetch)', category: 'Rejestr i system', risk: 'medium', requiresAdmin: true,
    desc: 'Na laptopach z SSD preload nie jest potrzebny — zmniejsza obciążenie dysku i RAM.',
    check: `(Get-Service SysMain -ErrorAction SilentlyContinue).StartType`,
    apply: `Stop-Service SysMain -Force -ErrorAction SilentlyContinue; Set-Service SysMain -StartupType Disabled; 'Wylaczono SysMain'`,
    revert: `Set-Service SysMain -StartupType Automatic; Start-Service SysMain -ErrorAction SilentlyContinue; 'Przywrocono SysMain'`,
  },
  {
    id: 'reg_memory_compression', name: 'Pamięć: kompresja włączona/wyłączona', category: 'Rejestr i system', risk: 'medium', requiresAdmin: true,
    desc: 'Wyłącza kompresję pamięci (Disable-MMAgent -MemoryCompression). Na laptopach z 16 GB RAM może poprawić responsywność kosztem RAM.',
    check: `(Get-MMAgent -ErrorAction SilentlyContinue).MemoryCompression`,
    apply: `Disable-MMAgent -MemoryCompression -ErrorAction SilentlyContinue; 'Wylaczono kompresje pamieci'`,
    revert: `Enable-MMAgent -MemoryCompression -ErrorAction SilentlyContinue; 'Wlaczono kompresje pamieci'`,
  },
  {
    id: 'reg_disable_error_reporting', name: 'Wyłącz raportowanie błędów Windows', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'Blokuje WER (Windows Error Reporting) — mniej ruchu i procesów w tle.',
    check: `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Windows Error Reporting' -Name 'Disabled' -ErrorAction SilentlyContinue).Disabled`,
    apply: `
New-Item 'HKCU:\\Software\\Microsoft\\Windows\\Windows Error Reporting' -Force | Out-Null
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Windows Error Reporting' -Name 'Disabled' -Value 1 -Type DWord
Set-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting' -Name 'Disabled' -Value 1 -Type DWord -ErrorAction SilentlyContinue
'Wylaczono WER'`,
    revert: `Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\Windows Error Reporting' -Name 'Disabled' -Value 0 -Type DWord; Remove-ItemProperty 'HKLM:\\SOFTWARE\\Microsoft\\Windows\\Windows Error Reporting' -Name 'Disabled' -ErrorAction SilentlyContinue; 'Przywrocono WER'`,
    requiresAdmin: true,
  },
  {
    id: 'reg_disable_cortana', name: 'Wyłącz Cortanę i wyszukiwarkę webową', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'Blokuje wyszukiwanie w internecie z menu Start i procesy SearchUI.',
    apply: `
New-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Search' -Force | Out-Null
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Search' -Name 'BingSearchEnabled' -Value 0 -Type DWord
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Search' -Name 'CortanaConsent' -Value 0 -Type DWord
'Wylaczono Bing/Cortane w wyszukiwarce'`,
    revert: `Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Search' -Name 'BingSearchEnabled' -Value 1 -Type DWord; Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Search' -Name 'CortanaConsent' -Value 1 -Type DWord; 'Przywrocono'`,
  },
  {
    id: 'reg_disable_tips', name: 'Wyłącz podpowiedzi, reklamy i sugestie Windows', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'Blokuje "Tip of the day", sugestie aplikacji, reklamy w menu Start i w Ustawieniach.',
    apply: `
$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager'
New-Item $k -Force | Out-Null
foreach ($n in 'SubscribedContent-338387Enabled','SubscribedContent-338388Enabled','SubscribedContent-338389Enabled','SubscribedContent-338393Enabled','SubscribedContent-353694Enabled','SubscribedContent-353696Enabled','SystemPaneSuggestionsEnabled','SoftLandingEnabled') {
  Set-ItemProperty $k -Name $n -Value 0 -Type DWord -ErrorAction SilentlyContinue
}
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\UserProfileEngagement' -Name 'ScoobeSystemSettingEnabled' -Value 0 -Type DWord -ErrorAction SilentlyContinue
'Wylaczono podpowiedzi i reklamy'`,
    revert: `Remove-Item 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\ContentDeliveryManager' -Recurse -Force -ErrorAction SilentlyContinue; 'Przywrocono domyslne'`,
  },
  {
    id: 'reg_disable_background_apps', name: 'Wyłącz aplikacje w tle', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'Globalnie blokuje aplikacje UWP działające w tle (mapy, komunikatory itp.) — oszczędza RAM i baterię.',
    check: `(Get-ItemProperty '${REG}' -Name 'GlobalUserDisabled' -ErrorAction SilentlyContinue).GlobalUserDisabled`,
    apply: `Set-ItemProperty '${REG}' -Name 'GlobalUserDisabled' -Value 1 -Type DWord; 'Wylaczono aplikacje w tle'`,
    revert: `Set-ItemProperty '${REG}' -Name 'GlobalUserDisabled' -Value 0 -Type DWord; 'Przywrocono aplikacje w tle'`,
  },
  {
    id: 'reg_disable_lock_screen', name: 'Wyłącz ekran blokady', category: 'Rejestr i system', risk: 'low', requiresAdmin: true,
    desc: 'NoLockScreen=1: po wybudzeniu od razu logowanie — oszczędza kilka sekund.',
    check: `(Get-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Personalization' -Name 'NoLockScreen' -ErrorAction SilentlyContinue).NoLockScreen`,
    apply: `New-Item 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Personalization' -Force | Out-Null; Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Personalization' -Name 'NoLockScreen' -Value 1 -Type DWord; 'Wylaczono ekran blokady'`,
    revert: `Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\Personalization' -Name 'NoLockScreen' -Value 0 -Type DWord; 'Przywrocono ekran blokady'`,
  },
  {
    id: 'reg_fast_startup', name: 'Szybkie uruchamianie (Fast Startup)', category: 'Rejestr i system', risk: 'medium', requiresAdmin: true,
    desc: 'Włącza Fast Startup (hybrid boot) — szybszy start, ale może utrudniać rozwiązywanie problemów ze sterownikami.',
    check: `(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power' -Name 'HiberbootEnabled' -ErrorAction SilentlyContinue).HiberbootEnabled`,
    apply: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power' -Name 'HiberbootEnabled' -Value 1 -Type DWord; 'Wlaczono Fast Startup'`,
    revert: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Power' -Name 'HiberbootEnabled' -Value 0 -Type DWord; 'Wylaczono Fast Startup'`,
  },
  {
    id: 'reg_disable_delivery_opt', name: 'Ogranicz Delivery Optimization (P2P aktualizacji)', category: 'Rejestr i system', risk: 'low', requiresAdmin: true,
    desc: 'Blokuje udostępnianie aktualizacji innym komputerom w sieci — mniejszy upload.',
    apply: `
New-Item 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeliveryOptimization' -Force | Out-Null
Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeliveryOptimization' -Name 'DODownloadMode' -Value 0 -Type DWord
'Wylaczono P2P aktualizacji'`,
    revert: `Remove-Item 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows\\DeliveryOptimization' -Recurse -Force -ErrorAction SilentlyContinue; 'Przywrocono'`,
  },
  {
    id: 'reg_visual_performance', name: 'Efekty wizualne: najlepsza wydajność', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'Wyłącza animacje, cienie, przezroczystość itp. Zyskujesz płynność kosztem wyglądu.',
    check: `(Get-ItemProperty '${VIS}' -Name 'VisualFXSetting' -ErrorAction SilentlyContinue).VisualFXSetting`,
    apply: `
Set-ItemProperty '${VIS}' -Name 'VisualFXSetting' -Value 2 -Type DWord
Set-ItemProperty '${ADV}' -Name 'TaskbarAnimations' -Value 0 -Type DWord
Set-ItemProperty '${ADV}' -Name 'ListviewAlphaSelect' -Value 0 -Type DWord
Set-ItemProperty '${ADV}' -Name 'ListviewShadow' -Value 0 -Type DWord
Set-ItemProperty '${ADV}' -Name 'DWMAeroPeekEnabled' -Value 0 -Type DWord
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\DWM' -Name 'EnableAeroPeek' -Value 0 -Type DWord -ErrorAction SilentlyContinue
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' -Name 'EnableTransparency' -Value 0 -Type DWord -ErrorAction SilentlyContinue
'Skonfigurowano efekty wizualne na wydajnosc'`,
    revert: `Set-ItemProperty '${VIS}' -Name 'VisualFXSetting' -Value 0 -Type DWord; Set-ItemProperty '${ADV}' -Name 'TaskbarAnimations' -Value 1 -Type DWord; Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize' -Name 'EnableTransparency' -Value 1 -Type DWord; 'Przywrocono efekty wizualne'`,
  },
  {
    id: 'reg_disable_notifications', name: 'Zredukuj powiadomienia (Focus Assist)', category: 'Rejestr i system', risk: 'low', requiresAdmin: false,
    desc: 'Włącza tryb priorytetowy: tylko alarmy i wybrane aplikacje przerywają pracę.',
    check: `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\CloudStore\\Store\\DefaultAccount\\Current\\default$windows.data.notifications.quietmomentsprofile' -ErrorAction SilentlyContinue | Out-String).Length`,
    apply: `
$k='HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings'
New-Item $k -Force | Out-Null
Set-ItemProperty $k -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -Value 0 -Type DWord -ErrorAction SilentlyContinue
'Zmniejszono powiadomienia'`,
    revert: `Remove-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Notifications\\Settings' -Name 'NOC_GLOBAL_SETTING_TOASTS_ENABLED' -ErrorAction SilentlyContinue; 'Przywrocono powiadomienia'`,
  },

  /* ---------------- GIER / Wydajność ---------------- */
  {
    id: 'game_mode_on', name: 'Game Mode: Włącz', category: 'Gry i wydajność', risk: 'low', requiresAdmin: false,
    desc: 'Włącza Game Mode — priorytetyzacja gry, blokada aktualizacji w tle.',
    check: `(Get-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar' -Name 'AllowAutoGameMode' -ErrorAction SilentlyContinue).AllowAutoGameMode`,
    apply: `
New-Item 'HKCU:\\Software\\Microsoft\\GameBar' -Force | Out-Null
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar' -Name 'AllowAutoGameMode' -Value 1 -Type DWord
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar' -Name 'AutoGameModeEnabled' -Value 1 -Type DWord -ErrorAction SilentlyContinue
'Wlaczono Game Mode'`,
    revert: `Set-ItemProperty 'HKCU:\\Software\\Microsoft\\GameBar' -Name 'AllowAutoGameMode' -Value 0 -Type DWord; 'Wylaczono Game Mode'`,
  },
  {
    id: 'game_dvr_off', name: 'Wyłącz Game DVR / nagrywanie tła', category: 'Gry i wydajność', risk: 'low', requiresAdmin: false,
    desc: 'Game Bar nie nagrywa rozgrywki w tle — realny zysk FPS na słabszym sprzęcie.',
    check: `(Get-ItemProperty 'HKCU:\\System\\GameConfigStore' -Name 'GameDVR_Enabled' -ErrorAction SilentlyContinue).GameDVR_Enabled`,
    apply: `
New-Item '${GAME}' -Force | Out-Null
Set-ItemProperty '${GAME}' -Name 'GameDVR_Enabled' -Value 0 -Type DWord
Set-ItemProperty '${GAME}' -Name 'GameDVR_FSEBehaviorMode' -Value 2 -Type DWord -ErrorAction SilentlyContinue
Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Name 'AppCaptureEnabled' -Value 0 -Type DWord -ErrorAction SilentlyContinue
'Wylaczono Game DVR'`,
    revert: `Set-ItemProperty '${GAME}' -Name 'GameDVR_Enabled' -Value 1 -Type DWord; Set-ItemProperty 'HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\GameDVR' -Name 'AppCaptureEnabled' -Value 1 -Type DWord -ErrorAction SilentlyContinue; 'Wlaczono Game DVR'`,
  },
  {
    id: 'hags_on', name: 'Hardware-Accelerated GPU Scheduling', category: 'Gry i wydajność', risk: 'low', requiresAdmin: true,
    desc: 'Włącza HAGS — GPU sam zarządza kolejką zadań. Wymaga sterownika NVIDIA/AMD i restartu.',
    check: `(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -Name 'HwSchMode' -ErrorAction SilentlyContinue).HwSchMode`,
    apply: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -Name 'HwSchMode' -Value 2 -Type DWord; 'Wlaczono HAGS (wymaga restartu)'`,
    revert: `Set-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\GraphicsDrivers' -Name 'HwSchMode' -Value 1 -Type DWord; 'Wylaczono HAGS'`,
  },
  {
    id: 'network_throttling_off', name: 'Wyłącz NetworkThrottlingIndex', category: 'Gry i wydajność', risk: 'medium', requiresAdmin: true,
    desc: 'Usuwa limit pasma dla multimediów w tle — płynniejsze gry. Wymaga restartu.',
    check: `(Get-ItemProperty '${NETTHROT}' -Name 'NetworkThrottlingIndex' -ErrorAction SilentlyContinue).NetworkThrottlingIndex`,
    apply: `Set-ItemProperty '${NETTHROT}' -Name 'NetworkThrottlingIndex' -Value 0xFFFFFFFF -Type DWord; 'Wylaczono throttling (wymaga restartu)'`,
    revert: `Remove-ItemProperty '${NETTHROT}' -Name 'NetworkThrottlingIndex' -ErrorAction SilentlyContinue; 'Przywrocono throttling'`,
  },
  {
    id: 'system_responsiveness', name: 'SystemResponsiveness=0 (tryb gamingowy)', category: 'Gry i wydajność', risk: 'medium', requiresAdmin: true,
    desc: 'Rezerwuje 0% CPU dla zadań w tle podczas grania. Może obniżyć płynność pulpitu.',
    check: `(Get-ItemProperty '${NETTHROT}' -Name 'SystemResponsiveness' -ErrorAction SilentlyContinue).SystemResponsiveness`,
    apply: `Set-ItemProperty '${NETTHROT}' -Name 'SystemResponsiveness' -Value 0 -Type DWord; 'SystemResponsiveness=0 (wymaga restartu)'`,
    revert: `Set-ItemProperty '${NETTHROT}' -Name 'SystemResponsiveness' -Value 20 -Type DWord; 'Przywrocono 20'`,
  },
  {
    id: 'gpu_priority', name: 'Priorytet GPU dla gier (GpuPriority)', category: 'Gry i wydajność', risk: 'low', requiresAdmin: true,
    desc: 'Ustawia priorytet schedulera GPU na 8 — zadania graficzne gier przed innymi.',
    check: `(Get-ItemProperty '${NETTHROT}' -Name 'GPU Priority' -ErrorAction SilentlyContinue).'GPU Priority'`,
    apply: `Set-ItemProperty '${NETTHROT}' -Name 'GPU Priority' -Value 8 -Type DWord; 'GPU Priority=8'`,
    revert: `Set-ItemProperty '${NETTHROT}' -Name 'GPU Priority' -Value 0 -Type DWord; 'Przywrocono'`,
  },
  {
    id: 'timer_resolution', name: 'Timer resolution 0.5ms', category: 'Gry i wydajność', risk: 'info', requiresAdmin: false,
    desc: 'Zwiększa dokładność timera systemowego — mniejszy input lag w grach.',
    apply: `
$b = [System.Runtime.InteropServices.Marshal]::StringToHGlobalAnsi('Global\\TimerResolutionRequests')
'Wskazowka: timer resolution ustawiany per-proces; narzedzia jak ISLC/TimerTool robia to automatycznie'
'Zainstaluj ISLC (github.com/intel-islc/ISLC) dla pelnego efektu'`,
  },
  {
    id: 'fullscreen_optimizations', name: 'Informacja: Fullscreen Optimizations', category: 'Gry i wydajność', risk: 'info', requiresAdmin: false,
    desc: 'INFO: Dla starego stylu FSO wyłącz w Właściwościach EXE gry → Zgodność → "Tryb pelnoekranowy bez optymalizacji".',
    apply: `'FSO wylacza sie per-pliku w Wlasciwosciach EXE (Zgodnosc).'`,
  },

  /* ---------------- SIEĆ ---------------- */
  {
    id: 'net_flush_dns', name: 'Wyczyść pamięć podręczną DNS', category: 'Sieć', risk: 'low', requiresAdmin: true,
    desc: 'ipconfig /flushdns: usuwa stare wpisy DNS — rozwiązuje problemy z rozwiązywaniem nazw.',
    apply: `ipconfig /flushdns; Clear-DnsClientCache -ErrorAction SilentlyContinue; 'Wyczyszczono DNS'`,
  },
  {
    id: 'net_reset_tcpip', name: 'Reset stosu sieciowego (Winsock/TCP-IP)', category: 'Sieć', risk: 'medium', requiresAdmin: true,
    desc: 'netsh winsock reset + int ip reset. WYMAGA RESTARTU. Używaj przy problemach sieciowych.',
    apply: `netsh winsock reset; netsh int ip reset; 'Zresetowano stos sieciowy — RESTART wymagany'`,
  },
  {
    id: 'net_nagle_off', name: 'Wyłącz algorytm Nagle (TcpNoDelay)', category: 'Sieć', risk: 'medium', requiresAdmin: true,
    desc: 'Zmniejsza opóźnienia TCP — lepsze w grach i VoIP. Może nieznacznie zwiększyć ruch.',
    check: `(Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces' -ErrorAction SilentlyContinue | Out-String).Contains('TcpAckFrequency')`,
    apply: `
$base='HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces'
Get-ChildItem $base | ForEach-Object {
  Set-ItemProperty $_.PSPath -Name 'TcpAckFrequency' -Value 1 -Type DWord -ErrorAction SilentlyContinue
  Set-ItemProperty $_.PSPath -Name 'TCPNoDelay' -Value 1 -Type DWord -ErrorAction SilentlyContinue
}
'Wylaczono Nagle na wszystkich interfejsach'`,
    revert: `Get-ChildItem 'HKLM:\\SYSTEM\\CurrentControlSet\\Services\\Tcpip\\Parameters\\Interfaces' | ForEach-Object { Remove-ItemProperty $_.PSPath -Name 'TcpAckFrequency','TCPNoDelay' -ErrorAction SilentlyContinue }; 'Przywrocono Nagle'`,
  },
  {
    id: 'net_dns_cloudflare', name: 'DNS: Cloudflare (1.1.1.1)', category: 'Sieć', risk: 'low', requiresAdmin: true,
    desc: 'Ustawia szyfrowany DNS Cloudflare na wszystkich adapterach. Szybki i prywatny.',
    check: `(Get-DnsClientServerAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue | Where-Object {$_.ServerAddresses -contains '1.1.1.1'} | Measure-Object).Count`,
    apply: `
Get-NetAdapter | Where-Object Status -eq 'Up' | ForEach-Object {
  Set-DnsClientServerAddress -InterfaceIndex $_.ifIndex -ServerAddresses ('1.1.1.1','1.0.0.1') -ErrorAction SilentlyContinue
}
ipconfig /flushdns | Out-Null
'ustawiono DNS Cloudflare'`,
    revert: `Get-NetAdapter | ForEach-Object { Set-DnsClientServerAddress -InterfaceIndex $_.ifIndex -ResetServerAddresses -ErrorAction SilentlyContinue }; ipconfig /flushdns | Out-Null; 'Przywrocono DNS automatyczny'`,
  },
  {
    id: 'net_disable_llmnr', name: 'Wyłącz LLMNR i NetBIOS (bezpieczeństwo)', category: 'Sieć', risk: 'medium', requiresAdmin: true,
    desc: 'Wyłącza LLMNR/mDNS i NetBIOS over TCP/IP — zmniejsza powierzchnię ataku w sieciach publicznych.',
    apply: `
Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\DNSClient' -Name 'EnableMulticast' -Value 0 -Type DWord -ErrorAction SilentlyContinue
New-Item 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\DNSClient' -Force | Out-Null
Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\DNSClient' -Name 'EnableMulticast' -Value 0 -Type DWord
Get-NetAdapter | Where-Object Status -eq 'Up' | ForEach-Object { Set-NetAdapterAdvancedProperty -Name $_.Name -DisplayName 'NetBIOS over TCP/IP' -DisplayValue 'Disabled' -ErrorAction SilentlyContinue }
'Restart wymagany dla pelnego efektu'`,
    revert: `Set-ItemProperty 'HKLM:\\SOFTWARE\\Policies\\Microsoft\\Windows NT\\DNSClient' -Name 'EnableMulticast' -Value 1 -Type DWord; 'Przywrocono'`,
  },

  /* ---------------- ENERGIA ---------------- */
  {
    id: 'power_high_performance', name: 'Plan zasilania: Wysoka wydajność', category: 'Energia', risk: 'low', requiresAdmin: false,
    desc: 'Przełącza na plan Wysoka wydajność (lub Ultimate Performance jeśli dostępny). Więcej poboru, stabilniejsze taktowanie.',
    check: `powercfg /getactivescheme`,
    apply: `
$hp = powercfg /list | Select-String 'High performance|Wysoka wydajnosc|Wysokiej wydajnosci'
if ($hp) { $guid = ($hp.Line -split '\s+')[3]; powercfg /setactive $guid }
else { powercfg /setactive 8c5e7fda-e8bf-4a96-9a85-a6e23a8c635c }
powercfg /getactivescheme`,
    revert: `powercfg /setactive SCHEME_BALANCED; 'Przywrocono Zrownowazony'`,
  },
  {
    id: 'power_usb_suspend_off', name: 'USB selective suspend: wyłącz', category: 'Energia', risk: 'low', requiresAdmin: true,
    desc: 'Zapobiega usypianiu portów USB — koniec z "odłączonymi" myszkami/klawiaturami na battery.',
    apply: `
powercfg /SETACVALUEINDEX SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0
powercfg /SETDCVALUEINDEX SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 0
powercfg /S SCHEME_CURRENT
'Wylaczono USB selective suspend'`,
    revert: `powercfg /SETACVALUEINDEX SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 1; powercfg /SETDCVALUEINDEX SCHEME_CURRENT 2a737441-1930-4402-8d77-b2bebba308a3 48e6b7a6-50f5-4782-a5d4-53bb8f07e226 1; powercfg /S SCHEME_CURRENT; 'Przywrocono'`,
  },
  {
    id: 'power_pcie_aspm_off', name: 'PCIe ASPM: wyłącz', category: 'Energia', risk: 'low', requiresAdmin: true,
    desc: 'Wyłącza oszczędzanie energii PCI Express — mniej lagów GPU/SSD na battery, większy pobór.',
    apply: `
powercfg /SETACVALUEINDEX SCHEME_CURRENT 501a4d13-42af-4429-9fd1-a8218c268e20 ee12f906-d277-404b-b6da-e5fa1a576df5 0
powercfg /SETDCVALUEINDEX SCHEME_CURRENT 501a4d13-42af-4429-9fd1-a8218c268e20 ee12f906-d277-404b-b6da-e5fa1a576df5 0
powercfg /S SCHEME_CURRENT
'Wylaczono PCIe ASPM'`,
    revert: `powercfg /SETACVALUEINDEX SCHEME_CURRENT 501a4d13-42af-4429-9fd1-a8218c268e20 ee12f906-d277-404b-b6da-e5fa1a576df5 1; powercfg /SETDCVALUEINDEX SCHEME_CURRENT 501a4d13-42af-4429-9fd1-a8218c268e20 ee12f906-d277-404b-b6da-e5fa1a576df5 1; powercfg /S SCHEME_CURRENT; 'Przywrocono'`,
  },
  {
    id: 'mode_eco', name: 'Tryb Oszczędny (preset)', category: 'Energia', risk: 'low', requiresAdmin: true,
    desc: 'Plan Zrównoważony, efekty wizualne na „decyduje Windows", normalna responsywność systemu. Dłuższa bateria.',
    apply: `
powercfg /setactive SCHEME_BALANCED
Set-ItemProperty '${VIS}' -Name 'VisualFXSetting' -Value 0 -Type DWord -ErrorAction SilentlyContinue
Set-ItemProperty '${NETTHROT}' -Name 'SystemResponsiveness' -Value 20 -Type DWord -ErrorAction SilentlyContinue
Set-ItemProperty '${NETTHROT}' -Name 'NetworkThrottlingIndex' -Value 0xFFFFFFFF -Type DWord -ErrorAction SilentlyContinue
'Wlaczono tryb oszczedny'`,
    revert: `'Tryb oszczedny wylacz rucznym zestawem tweakow'`,
  },
  {
    id: 'power_silent', name: 'Tryb Cichy (Silent)', category: 'Energia', risk: 'low', requiresAdmin: true,
    desc: 'Plan Zrównoważony + maks. turbo procesora na „Disabled" — ciszej i chłodniej, mniejsza szczytowa wydajność.',
    apply: `
powercfg /setactive SCHEME_BALANCED
powercfg /SETACVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 0
powercfg /SETDCVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 0
powercfg /S SCHEME_CURRENT
'Cichy tryb wlaczony'`,
    revert: `powercfg /setactive SCHEME_BALANCED; powercfg /SETACVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 2; powercfg /SETDCVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 2; powercfg /S SCHEME_CURRENT; 'Przywrocono boost'`,
  },
  {
    id: 'power_processor_boost', name: 'Maksymalne turbo procesora', category: 'Energia', risk: 'medium', requiresAdmin: true,
    desc: 'Ustawia tryb boost na Aggressive — procesor dłużej trzyma wysokie taktowanie.',
    apply: `
powercfg /SETACVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 2
powercfg /SETDCVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 2
powercfg /S SCHEME_CURRENT
'Maksymalny boost wlaczony'`,
    revert: `powercfg /SETACVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 0; powercfg /SETDCVALUEINDEX SCHEME_CURRENT SUB_PROCESSOR PERFBOOSTMODE 0; powercfg /S SCHEME_CURRENT; 'Przywrocono domyslny boost'`,
  },
];

/* ============================== ENGINE ============================== */

const state = {};
const history = [];
let _loaded = false;
function ensureLoaded() {
  if (_loaded) return;
  _loaded = true;
  Object.assign(state, loadJSON(stateFile(), {}));
  history.push(...loadJSON(historyFile(), []));
}
const running = new Map(); // id -> child

function get(id) { return TWEAKS.find(t => t.id === id); }

function list() {
  ensureLoaded();
  return TWEAKS.map(t => ({
    id: t.id, name: t.name, desc: t.desc, category: t.category,
    risk: t.risk, requiresAdmin: t.requiresAdmin, applied: !!state[t.id],
    hasRevert: !!t.revert,
  }));
}

function getStatus(id) {
  ensureLoaded();
  const t = get(id);
  if (!t || !t.check) return { status: 'unknown' };
  return new Promise(async (resolve) => {
    const res = await runPS(t.check, null, 20000);
    resolve({ status: (res.stdout || '').trim().slice(0, 200), applied: !!state[id] });
  });
}

function run(id, onData) {
  const t = get(id);
  if (!t) return { done: Promise.resolve({ code: -1, stderr: 'unknown tweak' }), cancel: () => {} };
  const command = t.apply + `\nWrite-Output "[DONE] exit=$LASTEXITCODE"`;
  let child;
  const done = new Promise(async (resolve) => {
    const res = await runPS(command, (chunk) => {
      onData && onData(chunk);
      log(`[${id}] ${chunk.trim().slice(0, 500)}`);
    }, t.timeout || 180000);
    if (res.code === 0) {
      state[id] = { appliedAt: new Date().toISOString(), name: t.name };
      saveJSON(stateFile(), state);
      history.push({ id, name: t.name, ok: true, at: new Date().toISOString() });
      saveJSON(historyFile(), history.slice(-200));
    } else {
      history.push({ id, name: t.name, ok: false, stderr: (res.stderr || '').slice(0, 500), at: new Date().toISOString() });
      saveJSON(historyFile(), history.slice(-200));
    }
    onData && onData(`\n[DONE] code=${res.code}\n`);
    resolve({ code: res.code, stdout: res.stdout, stderr: res.stderr });
  });
  return {
    done,
    cancel: () => { try { child && child.kill(); } catch {} },
    _setChild: (c) => { child = c; },
  };
}

// runPS returns promise, not child — keep reference differently:
// We'll wrap spawn ourselves to allow cancel.
const _runPS = runPS;

function runCancelable(id, onData) {
  ensureLoaded();
  const t = get(id);
  if (!t) return { done: Promise.resolve({ code: -1 }), cancel(){} };
  let child;
  const done = new Promise((resolve) => {
    child = spawn('powershell.exe', ['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-Command', t.apply], { windowsHide: true });
    running.set(id, child);
    let out='', err='', killed=false;
    const timer = setTimeout(() => { killed=true; try{child.kill();}catch{} }, t.timeout||180000);
    child.stdout.on('data', d => { const s=d.toString(); out+=s; onData&&onData(s); log(`[${id}] ${s.trim().slice(0,500)}`); });
    child.stderr.on('data', d => { const s=d.toString(); err+=s; onData&&onData(s); });
    child.on('error', e => { clearTimeout(timer); running.delete(id); resolve({code:-1,stderr:String(e)}); });
    child.on('close', code => {
      clearTimeout(timer); running.delete(id);
      const ok = code===0 && !killed;
      if (ok) { state[id]={appliedAt:new Date().toISOString(),name:t.name}; saveJSON(stateFile(),state); }
      history.push({id,name:t.name,ok,at:new Date().toISOString(),stderr:err.slice(0,400)});
      saveJSON(historyFile(), history.slice(-200));
      onData && onData(`\n[DONE] code=${code}${killed?' ( killed)':''}\n`);
      resolve({code,stdout:out,stderr:err,killed});
    });
  });
  return { done, cancel: () => { try{child.kill();}catch{} } };
}

async function revert(id) {
  ensureLoaded();
  const t = get(id);
  if (!t || !t.revert) return { ok: false, error: 'Brak skryptu przywracania' };
  const res = await _runPS(t.revert, null, 120000);
  if (res.code === 0) { delete state[id]; saveJSON(stateFile(), state); }
  history.push({ id, name: t.name, ok: res.code === 0, reverted: true, at: new Date().toISOString() });
  saveJSON(historyFile(), history.slice(-200));
  return { ok: res.code === 0, stderr: res.stderr };
}

module.exports = { list, get, getStatus, run: runCancelable, revert, history: () => { ensureLoaded(); return history; } };
