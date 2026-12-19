# vstui

Terminal için, VS Code gibi çalışan bir kod düzenleyicisi: aynı komutlar, tuşlar, ayar dosyaları ve temalar.

[English](../../README.md) · [한국어](README.ko.md) · [日本語](README.ja.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md) · [Deutsch](README.de.md) · [Français](README.fr.md) · [Español](README.es.md) · [Italiano](README.it.md) · [Português (Brasil)](README.pt-BR.md) · [Русский](README.ru.md) · **Türkçe** · [Polski](README.pl.md) · [Čeština](README.cs.md) · [Magyar](README.hu.md)

![vstui · Sohbet · Git](../images/workspace.svg)

## Özellikler

- **Çalışma ekranı**: Gezgin, düzenleyici sekmeleri, Go to File (Ctrl+P), Komut Paleti (Ctrl+Shift+P, F1) ve Durum Çubuğu. Fare de çalışır.
- **Düzenleme**: birden çok imleç, geri alma ve yineleme, dosyada bulma ve değiştirme (büyük/küçük harf, tam sözcük, normal ifadeler), dosyalar arasında arama ve değiştirme.
- **Katlama, ana hat ve içerik haritası**: kod bloklarını katlama (aralıklar dil sunucusundan, yoksa girintiden ve `#region` işaretlerinden), dosyanın simgeleri Gezgin'in Ana Hat bölümünde ve düzenleyicinin üstünde içerik haritası çubuğu.
- **Söz dizimi vurgulama**: Rust, TypeScript, JavaScript ve JSON için tree-sitter ile.
- **Dil özellikleri**, dil sunucularından (LSP): üzerine gelince bilgi, tamamlama, tanıma gitme, başvurular, yeniden adlandırma, biçimlendirme, semboller ve sorunlar. rust-analyzer, typescript-language-server, pyright, gopls, clangd ve vscode-json-language-server PATH üzerindeyse vstui bunları başlatır. Başka sunucular da ekleyebilirsiniz.
- **Kaynak Denetimi**, git ile: değişiklikler, hazırlama, hazırlıktan çıkarma, atma, commit, Durum Çubuğunda dal ve düzenleyicinin kenar boşluğunda değişiklik işaretleri.
- **Tümleşik terminal**, panelde, birden çok terminal ile.
- **Çalıştır ve Hata Ayıkla**, hata ayıklama bağdaştırıcıları (DAP) ve `launch.json` ile: kesme noktaları, adım adım ilerleme, çağrı yığını, değişkenler, izleme ve hata ayıklama konsolu. Varsayılanlar: lldb-dap, debugpy ve dlv.
- **Görevler**, `tasks.json` dosyasından (Run Task, Run Build Task), `$tsc` ve `$rustc` gibi sorun eşleştiricileriyle.
- **Kod Parçacıkları**, VS Code biçiminde, kullanıcı ve çalışma alanı için.
- **Ayarlar**, bir ayarlar görünümünde ve `settings.json` dosyasında, kullanıcı ve çalışma alanı için (`.vscode/settings.json` de).
- **Klavye Kısayolları**, `when` koşullarıyla `keybindings.json` dosyasında; ayrıca bir Klavye Kısayolları düzenleyicisi.
- **Renk temaları**: Dark Modern, Light Modern, Dark+, Light+, Dark (Visual Studio), Light (Visual Studio), Dark High Contrast ve uzantılardan gelen temalar.
- **Uzantılar**, Open VSX'ten veya bir VSIX dosyasından. vstui, VS Code uzantılarını `vscode` API'sinin bir alt kümesiyle çalıştırır (komutlar, ayarlar, Durum Çubuğu öğeleri, çıkış kanalları ve dil sağlayıcıları). Web görünümleri, ağaç görünümleri ve özel düzenleyiciler desteklenmez.
- **Remote-SSH**: başka bir makinedeki bir klasörü açın. vstui kendi sunucusunu oraya kurar.
- **Çalışma Alanı Güveni**: siz güvenmeden bir klasörden hiçbir şey çalışmaz. Dil sunucuları bekler; görevler ve hata ayıklama oturumları önce sorar.
- **Ajanlar görünümü**: komut satırı programı olarak çalışan bir kodlama ajanıyla sohbet edin (`agents.provider` ayarı).
- **Markdown önizlemesi** (Ctrl+Shift+V, Ctrl+K V), `markdown.*` ayarlarıyla.
- **Görüntüleme dilleri**: İngilizcenin yanı sıra VS Code dil paketlerindeki 14 dilde arayüz (Configure Display Language, `--locale`).

## Gereksinimler

- macOS veya Linux.
- [Bun](https://bun.sh) (CI, Bun 1.4.5 ile test eder).
- [Rust](https://www.rust-lang.org/tools/install), kararlı araç zinciri (crate'ler 2024 sürümünü kullanır).
- git, Kaynak Denetimi için.
- ssh, Remote-SSH için.
- True color destekli bir terminal. Önerilenler:
  - **Kitty klavye protokolü** (Ghostty, Kitty, WezTerm, foot, …). Ctrl+Shift+P, Ctrl+, ve Ctrl+\` gibi tuşlar bu protokolü gerektirir. Protokol yoksa F1'e basın: Komut Paleti her komutu çalıştırır.
  - **Kitty grafikleri veya Sixel**, Etkinlik Çubuğu simgeleri ve Markdown önizlemesindeki görüntüler için. Diğer terminallerde simgeler tek hücre olur.
  - Bir **Nerd Font**, Durum Çubuğundaki simgeler için. Nerd Font yoksa `VSTUI_ICONS=unicode` ayarlayın.
- İsteğe bağlı: PATH üzerinde dil sunucuları ve hata ayıklama bağdaştırıcıları.

## Kurulum

Kaynaktan derleyin:

```sh
git clone https://github.com/SteelCrab/vstui.git
cd vstui
bun install
cargo build --release -p vstui-server
```

Bir `vstui` komutu için arayüz paketini bağlayın:

```sh
cd packages/ui
bun link
```

Bu, `vstui` komutunu Bun'ın genel bin klasörüne koyar (varsayılan olarak `~/.bun/bin`; `bun pm bin -g` bu yolu yazdırır). Bu klasör PATH üzerinde olmalıdır. Komutu kaldırmak için `packages/ui` içinde `bun unlink` çalıştırın.

## Çalıştırma

```sh
vstui                    # the current folder
vstui ~/projects/app     # a folder
vstui src/main.rs        # a file and its folder
vstui --locale ja        # the UI in Japanese for this run
vstui --diff old.rs new.rs
vstui --help
```

`bun link` olmadan, giriş dosyasını depo klasöründen çalıştırın:

```sh
bun packages/ui/src/main.ts [folder | file]
```

Henüz var olmayan bir dosya, onu kaydettiğinizde oluşturulur.

Arayüz, `vstui-server` sunucusunu başlatır. Sunucuyu şu sırayla arar: `$VSTUI_SERVER`, `target/debug/vstui-server`, `target/release/vstui-server` (depoda). İki derleme de varsa hata ayıklama derlemesi kullanılır.

### Başka bir makinedeki klasör (Remote-SSH)

```sh
vstui --remote ssh-remote+devbox ~/projects/app
vstui --remote ssh-remote+dev@192.0.2.10 /srv/app
vstui --folder-uri vscode-remote://ssh-remote+devbox/home/dev/app
```

- Ana bilgisayar, `ssh` komutunun kabul ettiği biçimdedir: `user@host` veya SSH yapılandırmanızdaki bir `Host`.
- ssh, parola sormadan oturum açabilmelidir (bir anahtar veya bir SSH ajanı ile).
- Uzak klasör verilmezse uzaktaki ana klasör açılır.
- vstui, `vstui-server` dosyası ana bilgisayarda yoksa veya başka bir sürümse onu `~/.vstui/bin/vstui-server` konumuna kopyalar. Bu, ana bilgisayarın işletim sistemi ve CPU türü sizin makinenizle aynıysa çalışır. Aksi halde o konuma uygun bir derleme koyun (`remote.SSH.serverPath` ayarı).
- Uygulamada Komut Paletinden **Remote-SSH: Connect to Host...** komutunu kullanın veya Durum Çubuğunun solundaki uzak bağlantı simgesine tıklayın.

## Kullanım

vstui, VS Code'un komut adlarını ve Linux ile Windows için varsayılan tuşlarını Ctrl ile kullanır. Terminaliniz Cmd tuşunu gönderiyorsa (Kitty klavye protokolü), Ctrl yerine Cmd de çalışır. Tüm komutlar Komut Paletinde bulunur: F1 veya Ctrl+Shift+P tuşlarına basın ve komut adının bir kısmını yazın. Komut Paleti önce son kullanılan komutları ve yalnızca şu anda uygulanabilen komutları gösterir (VS Code'un `when` koşulları). Clear Command History listeyi temizler.

| Görev | Tuşlar | Paletteki komut |
| --- | --- | --- |
| Sohbet | Ctrl+L | Agents: Workspace |
| Ajanlar | Ctrl+U | Agents: Provider |
| Yeni Sohbet | Ctrl+N | Agents: New Chat |
| Sohbetler | Ctrl+R | Agents: Chats |
| Değişiklikler | Ctrl+G | Git: Changes |
| Bir dosyayı adıyla açma | Ctrl+P | Go to File |
| Herhangi bir komutu çalıştırma | Ctrl+Shift+P, F1 | Show All Commands |
| Kaydetme | Ctrl+S | File: Save |
| Düzenleyiciyi kapatma | Ctrl+W | View: Close Editor |
| Sonraki veya önceki düzenleyici | Ctrl+PageDown, Ctrl+PageUp | View: Next Editor, View: Previous Editor |
| Dosyada bulma, değiştirme | Ctrl+F, Ctrl+H | Find, Replace |
| Tüm dosyalarda arama | Ctrl+Shift+F | Search: Find in Files |
| Gezgin | Ctrl+Shift+E | View: Show Explorer |
| Kaynak Denetimi | Ctrl+Shift+G | View: Show Source Control |
| Kenar Çubuğunu gösterme veya gizleme | Ctrl+B | View: Toggle Sidebar |
| Kenar Çubuğu ile düzenleyici arasında geçiş | Ctrl+E | View: Focus into Primary Side Bar |
| Terminal | Ctrl+\` | View: Toggle Terminal |
| Yeni terminal | Ctrl+Shift+\` | Terminal: Create New Terminal |
| Sorunlar | Ctrl+Shift+M | View: Toggle Problems |
| Tanıma, başvurulara gitme | F12, Shift+F12 | Go to Definition, Go to References |
| Bir sembolü yeniden adlandırma | F2 | Rename Symbol |
| Tamamlamaları gösterme | Ctrl+Space | Trigger Suggest |
| Dosyayı biçimlendirme | Shift+Alt+F | Format Document |
| Hızlı Düzeltme | Ctrl+. | Quick Fix... |
| Otomatik Düzelt | Shift+Alt+. | Auto Fix... |
| Yeniden Düzenle | Ctrl+Shift+R | Refactor... |
| Kaynak Eylemi |  | Source Action... |
| İçeri Aktarmaları Düzenle | Shift+Alt+O | Organize Imports |
| Tümünü Düzelt |  | Fix All |
| Parametre İpuçlarını Tetikle | Ctrl+Shift+Space | Trigger Parameter Hints |
| Sonraki Vurgulanan Simgeye Git | F7 | Go to Next Symbol Highlight |
| Önceki Vurgulanan Simgeye Git | Shift+F7 | Go to Previous Symbol Highlight |
| Çalışma Alanındaki Simgeye Git | Ctrl+T | Go to Symbol in Workspace... |
| Seçimi Genişlet | Shift+Alt+Right | Expand Selection |
| Seçimi Daralt | Shift+Alt+Left | Shrink Selection |
| Seçimi Biçimlendir | Ctrl+K Ctrl+F | Format Selection |
| Etkin Dosyayı Şununla Karşılaştır... |  | File: Compare Active File With... |
| Etkin Dosyayı Kaydedilenle Karşılaştır | Ctrl+K D | File: Compare Active File with Saved |
| Karşılaştırmak İçin Seç |  | File: Select for Compare |
| Seçilenle Karşılaştır |  | File: Compare with Selected |
| Sonraki Değişikliğe Git | N | Go to Next Change |
| Önceki Değişikliğe Git | P | Go to Previous Change |
| Satır İçi Görünümü Aç/Kapat | Tab | Diff Editor: Toggle Inline View |
| Dosya Aç | Enter | Git: Open File |
| Yukarıya veya aşağıya imleç ekleme | Ctrl+Alt+Up, Ctrl+Alt+Down | Edit: Add Cursor Above, Edit: Add Cursor Below |
| Bir bloğu katlama, katlamayı açma | Ctrl+Shift+[, Ctrl+Shift+] | Fold, Unfold |
| Tümünü katlama, tümünün katlamasını açma | Ctrl+K Ctrl+0, Ctrl+K Ctrl+J | Fold All, Unfold All |
| İçerik haritasında bir dosyaya veya simgeye gitme | Ctrl+Shift+. | Focus and Select Breadcrumbs |
| Hata ayıklamayı başlatma, devam etme | F5 | Debug: Start Debugging, Debug: Continue |
| Kesme noktası ekleme veya kaldırma | F9 | Debug: Toggle Breakpoint |
| Üzerinden, içine, dışına adımlama | F10, F11, Shift+F11 | Debug: Step Over, Debug: Step Into, Debug: Step Out |
| Hata ayıklamayı durdurma | Shift+F5 | Debug: Stop |
| Derleme görevini, herhangi bir görevi çalıştırma | Ctrl+Shift+B | Tasks: Run Build Task, Tasks: Run Task |
| Ayarlar | Ctrl+, | Preferences: Open Settings |
| Klavye kısayolları | Ctrl+K Ctrl+S | Preferences: Open Keyboard Shortcuts |
| Renk teması | Ctrl+K Ctrl+T | Preferences: Color Theme |
| Markdown önizlemesi, yanda önizleme | Ctrl+Shift+V, Ctrl+K V | Markdown: Open Preview, Markdown: Open Preview to the Side |
| Görüntüleme dilini değiştirme | | Configure Display Language |
| Uzantılar | Ctrl+Shift+X | View: Show Extensions |
| Ajanlar | Ctrl+Alt+I | Agents: Open Chat |
| Çıkış | Ctrl+Q | Quit |

Go to File içinde komutlar için `>`, dosyanın sembolleri için `@` yazın.

Go to File içinde `#` yazarak tüm çalışma alanında simge arayabilirsiniz. Hızlı düzeltmeleri açmak için satırın yanındaki ampule tıklayın. Diğer dosyalardaki metin değişiklikleri kaydedilmemiş sekmelerde görünür. Dosya oluşturma, yeniden adlandırma ve silme işlemleri hemen diske uygulanır.

Kaynak denetiminde değişiklikler, kaydedilmemiş düzenlemeler dahil çalışma ağacını dizinle karşılaştırır. Hazırlanan değişiklikler HEAD ile dizini karşılaştırır. Karşılaştırma salt okunurdur. Seçilen satırı düzenlemek için Enter tuşuna basın. Her taraf en fazla 2 MiB ve 100.000 satır UTF-8 metni destekler. `∅` dosya sonunda satır sonu olmadığını gösterir.

## Yapılandırma

vstui, VS Code'un dosya biçimlerini (yorum içerebilen JSON) okur.

| Dosya | Konum |
| --- | --- |
| Kullanıcı ayarları | `~/.config/vstui/settings.json` |
| Klavye kısayolları | `~/.config/vstui/keybindings.json` |
| Kullanıcı kod parçacıkları | `~/.config/vstui/snippets/<language>.json`, `~/.config/vstui/snippets/*.code-snippets` |
| Güvenilen klasörler | `~/.config/vstui/trusted-folders.json` |
| Görüntüleme dili | `~/.config/vstui/argv.json` (`"locale": "ko"`) |
| Komut geçmişi | `~/.config/vstui/command-history.json` |
| Çalışma alanı ayarları | `.vscode/settings.json`, `.vstui/settings.json` (ikisi de varsa bu geçerli olur) |
| Görevler | `.vscode/tasks.json`, `.vstui/tasks.json` |
| Başlatma yapılandırmaları | `.vscode/launch.json`, `.vstui/launch.json` |
| Çalışma alanı kod parçacıkları | `.vscode/*.code-snippets` |
| Uzantılar | `~/.vstui/extensions/` |

Kullanıcı klasörü `$VSTUI_CONFIG_DIR` klasörüdür. Bu yoksa `$XDG_CONFIG_HOME/vstui`, o da yoksa `~/.config/vstui` kullanılır.

Örnek bir `settings.json`:

```jsonc
{
  "editor.tabSize": 2,
  "diffEditor.renderSideBySide": true,
  "diffEditor.useInlineViewWhenSpaceIsLimited": true,
  "diffEditor.ignoreTrimWhitespace": true,
  "git.openDiffOnClick": true,
  "editor.codeActionsOnSave": { "source.organizeImports": "explicit" },
  "editor.formatOnType": false,
  "editor.formatOnPaste": false,
  "editor.lightbulb.enabled": "onCode",
  "editor.parameterHints.enabled": true,
  "editor.parameterHints.cycle": true,
  "editor.occurrencesHighlight": "singleFile",
  "files.trimTrailingWhitespace": true,
  "workbench.colorTheme": "Light Modern",
  "terminal.integrated.shell": "/bin/zsh",
  // Use another server for Python.
  "vstui.languageServers": {
    "python": { "command": ["pylsp"] }
  }
}
```

Çalıştırılacak bir programı seçen (dil sunucuları, hata ayıklama bağdaştırıcıları, terminal kabuğu, ssh, ajanlar) veya bir güvenlik ayarını değiştiren ayarlar yalnızca kullanıcı ayarlarında çalışır. Klonlanan bir depo bu ayarları belirleyemez.

Ortam değişkenleri:

| Değişken | Kullanım |
| --- | --- |
| `VSTUI_SERVER` | `vstui-server` ikili dosyasının yolu. |
| `VSTUI_ICONS` | `nerd`: tek hücrelik Nerd Font simgeleri. `unicode`: düz semboller. Varsayılan olarak Etkinlik Çubuğu, terminalin çizebildiği yerlerde simge görüntüleri gösterir. |
| `VSTUI_CONFIG_DIR` | Kullanıcı `settings.json` dosyasının klasörü (varsayılan `~/.config/vstui`). |
| `VSTUI_EXTENSIONS_DIR` | Yüklü uzantıların klasörü (varsayılan `~/.vstui/extensions`). |

## Ekran görüntüleri

![Gezgin, düzenleyicide bir Rust dosyası ve Durum Çubuğu ile vstui](../images/editor.svg)

Komut Paleti (Ctrl+Shift+P):

![Komut Paleti: "toggle" ile eşleşen komutlar ve tuşları](../images/command-palette.svg)

Dosyalarda arama (Ctrl+Shift+F):

![Arama görünümü: beş dosyada "counts" eşleşmeleri](../images/search.svg)

Kaynak Denetimi (Ctrl+Shift+G), kenar boşluğundaki değişiklik işaretleriyle:

![Kaynak Denetimi görünümü: hazırlanmış bir dosya, iki değişiklik ve bir commit iletisi](../images/source-control.svg)

Tümleşik terminal (Ctrl+\`):

![Düzenleyicinin altında git log ve ls çıktısını gösteren bir terminal](../images/terminal.svg)

Yanda Markdown önizlemesi (Ctrl+K V):

![Düzenleyicide bir README ve yanında önizlemesi: bir kod bloğu, bir tablo ve bir görev listesi](../images/markdown-preview.svg)

Light Modern temasıyla Ayarlar (Ctrl+,):

![Düzenleyici ayarlarına göre filtrelenmiş ayarlar görünümü, Light Modern temasıyla](../images/settings-light.svg)

## Geliştirme

```sh
bun run dev              # builds the debug server, then opens the repository folder in vstui
bun run dev ~/project    # the same, with another folder
```

CI üzerinde çalışan denetimler:

```sh
cargo clippy --workspace --all-targets -- -D warnings
cargo build -p vstui-server
cargo test --workspace
bun run typecheck
bun test --timeout 30000 packages/ui
```

Arayüz testleri hata ayıklama sunucusunu başlatır, bu yüzden önce sunucuyu derleyin. `bun run test` derlemeyi ve iki test paketini de çalıştırır.

`docs/images` içindeki ekran görüntülerini gerçek uygulamadan yeniden oluşturmak için `bun run screenshots` çalıştırın. Bu komut geçici bir klasörde örnek bir proje kullanır ve sizin ayarlarınızı asla okumaz.

Proje yapısı:

- `crates/core`: metin arabelleği, belgeler, geri alma, söz dizimi vurgulama, arama ve diff.
- `crates/protocol`: sunucunun ve arayüzün JSON-RPC türleri.
- `crates/server`: `vstui-server` ikili dosyası (dosyalar, git, ayarlar, dil sunucuları, terminaller, hata ayıklama bağdaştırıcıları, görevler).
- `packages/ui`: terminal arayüzü (Bun ve [OpenTUI](https://github.com/anomalyco/opentui)).
- `packages/protocol`: `crates/protocol` kaynağından üretilen TypeScript türleri.

## Lisans

MIT. Etkinlik Çubuğu simgeleri [Codicons](../../packages/ui/assets/icons/README.md) simgeleridir (CC BY 4.0). Yerleşik renk temaları VS Code'dan gelir ([MIT](../../packages/ui/themes/LICENSE.txt)).
