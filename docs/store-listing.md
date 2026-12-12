# Store listings

This page holds what the Chrome Web Store, Microsoft Edge Add-ons, Firefox Add-ons, and Opera Add-ons ask for when you create a listing. Copy the text into each dashboard. The first version of each listing has to be submitted by hand. After that, CI submits new versions to Edge Add-ons and Firefox Add-ons, and you upload them to the Chrome Web Store and Opera Add-ons by hand, as described in [Store releases and updates](development.md#store-releases-and-updates).

## Before the first submission

1. Create the developer accounts. The Chrome Web Store charges a one-time registration fee and requires 2-step verification. Microsoft Partner Center, Firefox Add-ons, and Opera Add-ons are free.
2. Make the privacy policy public at `https://wogether.live/privacy/`. Every Wogether server also serves the same text at `/privacy`. Set up the `privacy@wogether.live` mailbox that the policy names. See [Privacy](privacy.md).
3. Prepare a test server for reviewers. Wogether ships without a room server, so reviewers need an address to test with. Keep `WATCH_EXTENSION_ORIGINS` empty, or add each store's extension origin to it once the listing exists. Otherwise the server rejects the store builds. As its operator, you are responsible for what reviewers send to it. Turn off new rooms in the admin panel's server settings, or stop the server, while no review is pending.
4. Build the packages with `npm run zip`, `npm run zip:edge`, `npm run zip:firefox`, and `npm run zip:opera` in `extension/`, or download them from the GitHub Release.
5. After each store creates the listing, add its IDs and API credentials as repository secrets.

## Images

The files are in `extension/store-assets/`. Run `npm run store:assets` in `extension/` to regenerate them after the room panel changes. The screenshots use a neutral video page, so they don't tie the listing to any streaming site.

| File | Chrome Web Store | Edge Add-ons | Firefox Add-ons |
| --- | --- | --- | --- |
| `screenshot-1-chat.png`, `screenshot-2-reactions.png`, `screenshot-3-break.png` (1280×800) | Screenshots, at least one | Screenshots | Screenshots |
| `promo-small-440x280.png` | Small promo tile, required | Small promotional tile | Not used |
| `promo-marquee-1400x560.png` | Marquee promo tile | Large promotional tile | Not used |
| `store-logo-300x300.png` | Not used | Store logo | Not used |
| `extension/public/icons/wogether-128.png` | Store icon | Taken from the package | Taken from the package |

`icon.svg` is the source of the icon from the Wogether icon set.

## Listing details

| Field | Value |
| --- | --- |
| Name | Wogether |
| Summary | The package's localized `extensionDescription`. Chrome and Firefox read it from the package. |
| Category | Chrome: Entertainment. Edge: Entertainment. Firefox: Social & Communication. |
| Website | https://wogether.live |
| Support | A support page or address on wogether.live |
| Privacy policy | https://wogether.live/privacy/ |
| Languages | English, Turkish, German, Spanish, Brazilian Portuguese, Italian, Russian, Simplified Chinese, Korean, Japanese |

## Detailed description

Each store lets you add a description per language. The text doesn't name streaming sites, so the listing stays accurate as new sites are added.

### English

```text
Wogether lets you watch videos with friends in private rooms, as if you were on the same couch.

• Synchronized playback: when someone plays, pauses, or skips, everyone follows. Latecomers jump straight to the current moment.
• Room chat with typing indicators and notices, such as who skipped ahead.
• Emoji reactions that float across the screen, with your most used emojis one tap away.
• Breaks: pause now, in a few minutes, or when everyone is ready, with an optional note.
• Voice and video calls when the room server supports them.
• Host controls: invitation links, room passwords, and participant management.

Everyone uses their own account on the streaming site. Wogether only coordinates the room. Rooms run on a Wogether room server, either your own or one shared with you. Supported sites and server setup: wogether.live

Wogether is an independent project and isn't affiliated with any streaming service.
```

### Türkçe

```text
Wogether ile videoları arkadaşlarınızla özel odalarda, aynı koltuktaymış gibi birlikte izleyin.

• Eşzamanlı oynatma: Biri oynatır, duraklatır ya da ileri sararsa herkes aynı ana gelir. Sonradan katılanlar doğrudan o anki dakikadan başlar.
• Yazıyor göstergesi ve videoyu kimin ileri aldığı gibi bildirimlerle oda sohbeti.
• Ekranda uçuşan emoji tepkileri. En çok kullandığınız emojiler tek dokunuş uzağınızda.
• Molalar: Hemen, birkaç dakika sonra ya da herkes hazır olduğunda, isterseniz bir notla.
• Oda sunucusu destekliyorsa sesli ve görüntülü görüşme.
• Oda sahibi için davet bağlantıları, oda şifresi ve katılımcı yönetimi.

Herkes yayın sitesindeki kendi hesabını kullanır. Wogether yalnızca odayı koordine eder. Odalar bir Wogether oda sunucusunda çalışır: kendi sunucunuz ya da sizinle paylaşılan bir sunucu. Desteklenen siteler ve sunucu kurulumu: wogether.live

Wogether bağımsız bir projedir ve hiçbir yayın hizmetiyle bağlantılı değildir.
```

### Deutsch

```text
Mit Wogether schaust du Videos mit Freunden in privaten Räumen – als würdet ihr auf demselben Sofa sitzen.

• Synchrone Wiedergabe: Wenn jemand abspielt, pausiert oder spult, folgen alle. Wer später dazukommt, springt direkt zur aktuellen Stelle.
• Raum-Chat mit Tippanzeige und Hinweisen, etwa wer vorgespult hat.
• Emoji-Reaktionen, die über den Bildschirm schweben. Deine meistgenutzten Emojis sind nur einen Tipp entfernt.
• Pausen: sofort, in ein paar Minuten oder wenn alle bereit sind, auf Wunsch mit Notiz.
• Sprach- und Videoanrufe, wenn der Raumserver sie unterstützt.
• Für Gastgeber: Einladungslinks, Raumpasswörter und Teilnehmerverwaltung.

Alle nutzen ihr eigenes Konto beim Streamingdienst. Wogether koordiniert nur den Raum. Räume laufen auf einem Wogether-Raumserver, deinem eigenen oder einem, der mit dir geteilt wird. Unterstützte Seiten und Server-Einrichtung: wogether.live

Wogether ist ein unabhängiges Projekt und steht in keiner Verbindung zu einem Streamingdienst.
```

### Español

```text
Con Wogether puedes ver videos con tus amigos en salas privadas, como si estuvieran en el mismo sofá.

• Reproducción sincronizada: si alguien reproduce, pausa o adelanta, todos lo siguen. Quien llega tarde salta directamente al momento actual.
• Chat de la sala con indicador de escritura y avisos, como quién adelantó el video.
• Reacciones con emojis que flotan por la pantalla, con tus emojis más usados a un toque.
• Pausas: ahora, en unos minutos o cuando todos estén listos, con una nota opcional.
• Llamadas de voz y video si el servidor de la sala las admite.
• Para el anfitrión: enlaces de invitación, contraseña de la sala y gestión de participantes.

Cada persona usa su propia cuenta en el sitio de streaming. Wogether solo coordina la sala. Las salas funcionan en un servidor de salas de Wogether: el tuyo o uno compartido contigo. Sitios compatibles y configuración del servidor: wogether.live

Wogether es un proyecto independiente y no está afiliado a ningún servicio de streaming.
```

### Português (Brasil)

```text
Com o Wogether, você assiste a vídeos com seus amigos em salas privadas, como se estivessem no mesmo sofá.

• Reprodução sincronizada: se alguém der play, pausar ou avançar, todos acompanham. Quem chega depois vai direto para o momento atual.
• Chat da sala com indicador de digitação e avisos, como quem avançou o vídeo.
• Reações com emojis que flutuam pela tela, com seus emojis mais usados a um toque.
• Pausas: agora, em alguns minutos ou quando todos estiverem prontos, com uma nota opcional.
• Chamadas de voz e vídeo quando o servidor da sala oferece suporte.
• Para o anfitrião: links de convite, senha da sala e gerenciamento de participantes.

Cada pessoa usa a própria conta no site de streaming. O Wogether apenas coordena a sala. As salas funcionam em um servidor de salas do Wogether: o seu ou um compartilhado com você. Sites compatíveis e configuração do servidor: wogether.live

O Wogether é um projeto independente e não tem afiliação com nenhum serviço de streaming.
```

### Italiano

```text
Con Wogether guardi i video insieme agli amici in stanze private, come se foste sullo stesso divano.

• Riproduzione sincronizzata: se qualcuno avvia, mette in pausa o va avanti, tutti seguono. Chi arriva dopo salta subito al momento attuale.
• Chat della stanza con indicatore di scrittura e avvisi, ad esempio chi è andato avanti.
• Reazioni emoji che fluttuano sullo schermo, con le tue emoji più usate a portata di tocco.
• Pause: subito, tra qualche minuto o quando tutti sono pronti, con una nota facoltativa.
• Chiamate vocali e video se il server della stanza le supporta.
• Per chi ospita: link di invito, password della stanza e gestione dei partecipanti.

Ognuno usa il proprio account sul sito di streaming. Wogether coordina solo la stanza. Le stanze funzionano su un server Wogether: il tuo o uno condiviso con te. Siti supportati e configurazione del server: wogether.live

Wogether è un progetto indipendente e non è affiliato ad alcun servizio di streaming.
```

### Русский

```text
Wogether позволяет смотреть видео вместе с друзьями в приватных комнатах — будто вы сидите на одном диване.

• Синхронное воспроизведение: если кто-то запускает, ставит на паузу или перематывает видео, все следуют за ним. Опоздавшие сразу попадают на текущий момент.
• Чат комнаты с индикатором набора текста и уведомлениями, например о том, кто перемотал вперёд.
• Эмодзи-реакции, которые проплывают по экрану. Самые используемые эмодзи всегда под рукой.
• Перерывы: сейчас, через несколько минут или когда все будут готовы, с необязательной заметкой.
• Голосовые и видеозвонки, если сервер комнаты их поддерживает.
• Для хозяина комнаты: ссылки-приглашения, пароль комнаты и управление участниками.

Каждый использует свой аккаунт на стриминговом сайте. Wogether только координирует комнату. Комнаты работают на сервере Wogether — вашем собственном или том, которым с вами поделились. Поддерживаемые сайты и настройка сервера: wogether.live

Wogether — независимый проект, не связанный ни с одним стриминговым сервисом.
```

### 简体中文

```text
使用 Wogether，你可以和朋友在私密房间里一起看视频，就像坐在同一张沙发上。

• 同步播放：有人播放、暂停或跳转，所有人都会跟上。晚加入的人会直接跳到当前时刻。
• 房间聊天，带有输入提示和通知，例如谁快进了视频。
• 在屏幕上飘过的表情互动，常用表情一键可达。
• 休息：立即、几分钟后或大家都准备好时开始，可附加备注。
• 房间服务器支持时，可进行语音和视频通话。
• 房主功能：邀请链接、房间密码和成员管理。

每个人都使用自己在视频网站上的账号，Wogether 只负责协调房间。房间运行在 Wogether 房间服务器上：你自己的，或别人与你共享的。支持的网站和服务器设置：wogether.live

Wogether 是独立项目，与任何流媒体服务均无关联。
```

### 한국어

```text
Wogether로 친구들과 비공개 방에서 같은 소파에 앉은 것처럼 영상을 함께 보세요.

• 동기화 재생: 누군가 재생하거나 일시정지하거나 건너뛰면 모두가 함께 따라갑니다. 늦게 들어온 사람은 바로 현재 장면으로 이동합니다.
• 입력 중 표시와 누가 앞으로 넘겼는지 같은 알림이 있는 방 채팅.
• 화면 위로 떠오르는 이모지 반응. 자주 쓰는 이모지는 한 번의 탭으로 보낼 수 있습니다.
• 휴식: 지금, 몇 분 후, 또는 모두 준비되면 시작하고 메모도 남길 수 있습니다.
• 방 서버가 지원하면 음성 및 영상 통화.
• 방장 기능: 초대 링크, 방 비밀번호, 참가자 관리.

모두 스트리밍 사이트의 자기 계정을 사용하며, Wogether는 방만 조율합니다. 방은 Wogether 방 서버에서 운영됩니다. 직접 운영하는 서버나 공유받은 서버를 사용할 수 있습니다. 지원 사이트와 서버 설정: wogether.live

Wogether는 독립 프로젝트이며 어떤 스트리밍 서비스와도 제휴하지 않았습니다.
```

### 日本語

```text
Wogether なら、友だちとプライベートなルームで、同じソファにいるように動画を一緒に楽しめます。

• 同期再生：誰かが再生・一時停止・スキップすると全員がついてきます。途中参加の人は今のシーンにすぐ移動します。
• 入力中の表示や、誰が先に進めたかなどのお知らせ付きルームチャット。
• 画面を舞う絵文字リアクション。よく使う絵文字はワンタップで送れます。
• 休憩：今すぐ、数分後、または全員の準備ができたときに。メモも残せます。
• ルームサーバーが対応していれば音声・ビデオ通話。
• ホスト向け：招待リンク、ルームパスワード、参加者の管理。

各自がストリーミングサイトの自分のアカウントを使い、Wogether はルームの調整だけを行います。ルームは Wogether のルームサーバーで動きます。自分のサーバーでも、共有されたサーバーでも使えます。対応サイトとサーバーの設定：wogether.live

Wogether は独立したプロジェクトで、いかなるストリーミングサービスとも提携していません。
```

## Privacy disclosures

Keep these answers, the privacy notice in the extension, `data_collection_permissions` in `extension/wxt.config.ts`, and the [privacy policy](../resources/views/privacy.html) in step. A dashboard answer that doesn't match the policy or the extension's behavior is a policy violation in every store.

### What the extension sends

| Data | When | Chrome category | Firefox category |
| --- | --- | --- | --- |
| Display name and optional preset avatar identifier | Creating, joining, or updating a room profile. Display name also goes to the call service when requesting call access. | Personally identifiable information | `personallyIdentifyingInfo` |
| Voice and video | Only after the user joins a call and turns on a device | Personal communications | `personallyIdentifyingInfo`, `personalCommunications` |
| Random room credential, invitation token, room password | Creating, joining, or resuming a room; setting a password | Authentication information | `authenticationInfo` |
| Chat messages, break notes, emoji reactions, typing status | While in a room | Personal communications | `personalCommunications` |
| IP address | Every connection to the room server or call service | Location | `locationInfo` |
| Streaming page address (video ID) | Creating a room, changing the room video | Web history | `browsingActivity` |
| Play, pause, seek, readiness, player capability flags, coarse buffer risk, tab visibility, and timing used to coordinate playback | While in a room | User activity | `websiteActivity` |
| Video ID and player state read from the page | While in a room | Website content | `websiteContent` |

The extension connects after the user agrees to the privacy notice. Synchronization signals go to the chosen room server. Detailed buffer measurements, frame timings, and diagnostic displays stay in the browser. The extension sends no analytics or crash reports. Emoji usage counts, language, and the diagnostics setting stay in the browser.

### Prominent disclosure and consent

After installation, the background script opens the extension settings in a new tab. Until the user agrees, that page shows only the privacy notice, in the user's language:

- that Wogether has no server of its own or default server, that rooms run on a server the user chooses, and that its operator is responsible for the data;
- what is sent to that room server and when;
- that names and IP addresses are kept until the room closes, chat stays in server memory for an hour at most, and there are no ads, analytics, or tracking;
- a link to the privacy policy and an **Agree and continue** button.

Before agreement, the extension doesn't contact any server. Selecting Wogether on a video page shows "Open Settings and agree to the privacy notice first." After agreement, the user enters a room server address or opens an invitation. Until then, Wogether shows "Open Settings and set up your room server first." The settings page has a **Privacy** section with the policy link, how to request access or deletion, and **Withdraw consent**, which leaves the rooms open in the user's tabs and stops all server contact. Raise `privacyNoticeVersion` in `extension/storage.ts` when the notice changes in a way that needs new agreement.

## Chrome privacy practices

**Single purpose**

```text
Watch videos together with other people in synchronized rooms: shared playback, room chat, emoji reactions, breaks, and optional voice and video calls on supported streaming sites.
```

**Permission justifications**

| Permission | Justification |
| --- | --- |
| `storage` | Saves the room server address, display name, preset avatar selection, language, diagnostics setting, emoji usage counts, and the user's privacy choice. Keeps the active room's credential for the open tab session. |
| `activeTab` | Lets the toolbar popup show or hide the room panel in the current tab, and fill in a Wogether invitation link that is open in it. |
| `webNavigation` | Recognizes a Wogether invitation link when it opens in a tab, so the room opens on the right video page. The extension filters these events and records no browsing history. |
| `scripting` | After an extension update, restores the room panel in video tabs that are already open, so rooms continue without reloading the page. |
| Host permissions for supported streaming sites | Adds the Wogether button and room panel to the video page and reads and controls the page's video player to keep everyone in sync. |
| Optional host permissions (`https://*/*`, `http://localhost/*`, `http://127.0.0.1/*`) | Requested at runtime for the single room server address the user enters or an invitation names, so the extension can connect to it. Wogether has no server of its own. Users run their own servers, so the address isn't known in advance. |

**Remote code:** No. All code ships in the package.

**Data usage:** Select every Chrome category in the table above: Personally identifiable information, Authentication information, Personal communications, Location, Web history, User activity, and Website content. Leave Health information and Financial and payment information unselected.

Certify all three statements: the data isn't sold to third parties, isn't used or transferred for purposes unrelated to the single purpose, and isn't used or transferred to determine creditworthiness or for lending.

**Limited Use:** Section 10 of the privacy policy states that Wogether's use of information received from Chrome APIs adheres to the Chrome Web Store User Data Policy, including the Limited Use requirements, and lists who can see user data. The developer receives no user data. The server operator's administration panel shows display names and IP addresses only while a room is open, and never shows chat, notes, passwords, credentials, or call media.

**Privacy policy URL:** `https://wogether.live/privacy/`

## Firefox data collection

`extension/wxt.config.ts` declares the Firefox categories in the table above under `browser_specific_settings.gecko.data_collection_permissions.required`. The extension can't work without them, so none are optional. It sends no technical or interaction data, so `technicalAndInteraction` isn't declared. Firefox 142 and later, the minimum version, shows these categories in its own consent prompt during installation, in addition to the extension's notice. AMO reads the declaration from the package. Answer the listing's privacy questions the same way and give the policy URL above.

## Edge Add-ons

- Enter the privacy policy URL above. Edge requires it because the extension handles personal information.
- The extension's first-run notice is the prominent, user-facing disclosure that Edge's policy asks for when data is handled.
- Keep the Edge description free of references to other browsers or their stores. The descriptions in this file don't name any browser.
- Keep the test server running during certification. Reviewers test against it.

## Opera Add-ons

- Upload `wogether-extension-<version>-opera.zip`. Opera has no publishing API, so upload every new version by hand.
- Opera reviewers must be able to read the code, and the package's code is bundled and minified. Give them `wogether-extension-<version>-sources.zip` or a link to it. Its `README.md` lists the build steps: Node.js 24, `npm ci`, and `npm run zip:opera`.
- Enter the privacy policy URL above, and use the screenshots from [Images](#images).
- Give the reviewers the [reviewer notes](#reviewer-notes), and keep the test server running during review.

## Reviewer notes

Edge has a **Notes for certification** field, and Firefox has **Notes to reviewer**. Opera reviewers get the same notes. Chrome reviewers read the description and test the package. Replace `SERVER` with the address of the test server.

```text
Wogether has no server of its own. Each user enters the address of a self-hosted room server. Test server: https://SERVER (no account needed).

1. After installation, Wogether opens its settings with a privacy notice. Nothing is sent to any server before you select "Agree and continue".
2. On the settings page that appears, enter the test server address and a display name, select "Verify and save", and allow access to the server. The toolbar icon also opens a popup where the server can be changed and an invitation link joined.
3. Open a YouTube video, for example https://www.youtube.com/watch?v=jNQXAC9IVRw. Select "Wogether" next to the video's actions. The room panel opens beside the player.
4. Select "Invite", then "Copy". Open the link in a second browser profile with the extension and agree to the notice. The invitation fills in the server address. Choose another display name, select "Verify and save", and allow access. The second profile joins the same room.
5. Play, pause, or seek in either window, and the other follows. Try the chat, the emoji row and box, and "Take a break".
6. To withdraw consent, open the settings and select "Withdraw consent" under Privacy. Wogether leaves the room and stops contacting the server.

YouTube works without signing in. Netflix and Disney+ require a subscription.
```

For Firefox, upload `wogether-extension-<version>-sources.zip` as the source code. Its `README.md` lists the build steps: Node.js 24, `npm ci`, and `npm run zip:firefox`. The add-on ID is `extension@wogether.live`. AMO binds the listing to it permanently.
