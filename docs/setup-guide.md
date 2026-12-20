# はじめての環境セットアップ

対象：yamabikoを初めて準備する管理者。確認日：2026-12-16。Firebase・Google Cloud・Apps Scriptの画面名は変更されることがあります。見つからない場合は、サービス名でコンソール内を検索してください。

**今は1〜6章の環境準備を進めてください。7章以降はコードを配置して実接続を確認する段階です。** ユーザー報告ではGCP上の受信から管理画面表示まで確認済みです。Gemini分類コードは実装済みですが、実API呼び出しは未確認で初期無効です。AI文案・送信・月次集計は未実装です。

## 1. 全体像と準備するもの

| 名前 | 役割 | 作業する場所 |
|---|---|---|
| Firebase | 画面の公開・Googleログイン・データ保存 | [Firebase Console](https://console.firebase.google.com/) |
| Google Cloud | Firebaseと共通のプロジェクト、課金・API・権限の管理 | [Cloud Console](https://console.cloud.google.com/) |
| Apps Script（GAS） | 団体のGmailを読み取り、データを保存する処理 | [Apps Script](https://script.google.com/) |
| GitHub / 手元のPC | ソースとマニュアル、画面・GASコードのビルド | このリポジトリ |

Firebase用と有料AI用に別々のプロジェクトを作る必要はありません。今回の構成は**1つのGoogle CloudプロジェクトにFirebaseを追加する構成**です。Firebaseから新規作成しても対応するCloudプロジェクトができます。

作業前に用意してください。

- 団体の受信用Googleアカウント。GASはこのアカウントで作成・実行します。
- 最初に管理画面へログインする人のGoogleメールアドレスと表示名。団体アカウントと同じでも別でも構いません。
- 請求を管理する人と支払い方法。Blazeは無料枠を含む従量課金です。
- 開発用PC。以下のコマンドはmacOSのターミナル、Linux、WindowsのWSLで実行します。PowerShellへそのまま貼り付けないでください。
- 課金・権限・運用を引き継げる担当者。Googleアカウントのパスワードは共有せず、必要な権限を各アカウントへ付与します。

初期構築を行うプロジェクト管理者と、日常的な管理画面ユーザーは別の権限です。画面のADMINになってもCloud管理者にはなりません。逆にCloudの権限を付けても画面の許可リストには自動登録されません。

### 設定値を控える

実際の値は手元の非公開メモに記録します。この表を公開リポジトリへ実値入りでコミットしないでください。

| 記録する値 | 例・用途 |
|---|---|
| プロジェクト表示名 | `yamabiko`（画面で見る名前） |
| プロジェクトID | `yamabiko-任意の識別子`（世界で一意、コマンドとGASで使う） |
| プロジェクト番号 | 数字だけの値（GASとの関連付けで使う） |
| Firebase Web設定 | apiKey / authDomain / projectId |
| 団体メール | 実際に問い合わせを受信するアカウント |
| 初期管理者 | Googleメールアドレス・表示名 |
| GAS Script ID | Apps Scriptの「プロジェクトの設定」で確認 |
| Hosting URL | 公開時に表示される `https://プロジェクトID.web.app` 等 |

**プロジェクトIDとプロジェクト番号は別です。** API key、Script ID、FirebaseアプリIDもそれぞれ別の値です。OAuth token・サービスアカウント秘密鍵・パスワードは記録票やチャットに貼らないでください。今回、サービスアカウント鍵の作成は不要です。

## 2. PCに開発環境を用意する

Gitと[mise](https://mise.jdx.dev/getting-started.html)をインストールし、ターミナルを開き直します。`git --version`と`mise --version`が表示されることを確認します。すでにこのリポジトリを開いている場合、cloneは不要です。

```sh
git clone https://github.com/greentea555/yamabiko.git
cd yamabiko
git switch main
git pull --ff-only origin main
mise install
mise exec -- npm install --global pnpm@11.15.1
mise exec -- pnpm install --frozen-lockfile
mise exec -- pnpm check
```

セットアップ手順と読み取り専用Gmailワーカーはmainへ統合済みです。以後の開発ではmainから目的別のfeatureブランチを作成してください。`mise install`はリポジトリ指定のNodeとJavaを導入します。Javaはローカル試験用で、GASへインストールするものではありません。

**完了の目安：** `pnpm check`がエラーなしで終了する。ローカル画面を見たい場合は`mise exec -- pnpm dev`を実行し、表示されたURLを開きます。終了はターミナルでCtrl+C。架空データとEmulatorでの練習は[ローカル開発手順](local-development.md)を参照してください。

## 3. Firebaseプロジェクトと課金を準備する

1. Firebase Consoleへプロジェクト管理者のアカウントでログインします。右上のアカウントを確認します。
2. 「プロジェクトを作成／追加」を選び、表示名を`yamabiko`にします。既存のCloudプロジェクトがある場合はそれを選び、重複作成しません。
3. 新規作成時は一意なプロジェクトIDを確認します。Google Analyticsは今回必須ではありません。
4. プロジェクトの設定からIDと番号を控えます。Cloud Consoleでも同じIDを選択できることを確認します。
5. Firebaseのプラン変更からBlazeを選び、責任者が請求先アカウントと支払い方法を確認して関連付けます。[料金プランの説明](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans)
6. Cloud Consoleの「お支払い」→該当請求先→「予算とアラート」で、このプロジェクトに絞った月次の通知用予算を作ります。通知先を確認し、50%・90%・100%などのしきい値を設定します。予算額は責任者が許容額を決めてください。

ここで設定する**通知用予算は、超過時に全サービスを自動停止する設定ではありません**。受信30通制限とも別です。対応サービス向けの支出上限設定が表示されても、Firestore・Hosting等を含む全請求の停止を保証するものとして扱わず対象を確認してください。[予算とアラート](https://docs.cloud.google.com/billing/docs/how-to/budgets)

**完了の目安：** FirebaseとCloudのプロジェクトIDが一致し、請求先と通知先が確認できる。

## 4. Firestore・Googleログイン・Webアプリを作る

### Firestore

1. Firebase Consoleで「Firestore Database」→「データベースを作成」を開きます。Realtime Databaseではありません。
2. **Standard edition / Native mode、データベースID `(default)`**を選びます。MongoDB互換や別名DBは今回のコードの対象外です。
3. ロケーションは東京`asia-northeast1`を選びます。選択肢と利用可能性を作成画面で確認してください。作成後にロケーションは変更できません。[ロケーション](https://firebase.google.com/docs/firestore/locations)
4. セキュリティ設定は本番モード（アクセス拒否が初期値）にします。公開テストモードで業務データを置かないでください。アプリ用Rulesは7章で配置します。[Firestoreの作成](https://firebase.google.com/docs/firestore/quickstart)

### Googleログイン

1. 「Authentication」→開始→「Sign-in method／ログイン方法」でGoogleを有効にします。
2. プロジェクトの公開名とサポートメールを設定し保存します。
3. 「Settings／設定」→「Authorized domains／承認済みドメイン」を開き、使用するHostingドメインを確認します。ドメイン欄に`https://`やパスは付けません。

この設定は管理画面用です。担当者にGmailの読み取り権限を要求するものではありません。[Googleログイン設定](https://firebase.google.com/docs/auth/web/google-signin)

新しいプロジェクトではlocalhostは自動登録されません。通常のローカル開発にはEmulatorを使います。本番Firebaseへローカルから接続試験するときだけ、実際に使うホストを承認済みドメインに追加し、試験後の要否を確認します。[ドメインの注意点](https://firebase.google.com/docs/auth/faq-and-troubleshooting)

### Webアプリの登録

1. Firebaseの「プロジェクトの設定」→「全般」→「マイアプリ」でWebアイコン`</>`を選びます。
2. ニックネームを`yamabiko-web`にして登録します。
3. SDK設定の`apiKey`、`authDomain`、`projectId`を控えます。表示されたサンプルJavaScriptをソースへ直接貼る必要はありません。

Firebase Web設定はブラウザで使う公開識別子です。秘密のGeminiキーとは別です。データ保護はRulesが担います。[Firebase API key](https://firebase.google.com/docs/projects/api-keys)

**完了の目安：** `(default)`のDB、Googleプロバイダー、Webアプリがそれぞれ作成済み。コレクションはまだ手作りしなくて構いません。

## 5. Google CloudのAPI・権限・OAuthを準備する

### API

Cloud Console上部で対象プロジェクトIDを確認し、「APIとサービス」→「ライブラリ」で次を有効にします。

| API | 今回の用途 |
|---|---|
| Cloud Firestore API (`firestore.googleapis.com`) | GASからデータを保存。既に有効なら変更不要 |
| Gmail API (`gmail.googleapis.com`) | 団体アカウントの受信を読む |
| Vertex AI API (`aiplatform.googleapis.com`) | Gemini分類を有効にする場合のみ。呼び出しは従量課金 |

今回の構成ではApps Script API、Cloud Functions、Cloud Run、Storageは不要です。Gemini分類を使う場合はVertex AI APIを有効にします。API keyは作成せず、GAS実行者のOAuth tokenで呼び出します。

### GAS実行者の権限

「IAMと管理」→「IAM」→「アクセスを許可」で、団体アカウントにFirestore用の**Cloud Datastore User (`roles/datastore.user`)**を付与します。Geminiを有効化する場合のみ、Vertex AI推論用の**Vertex AI User (`roles/aiplatform.user`)**も付与します。GASのプロジェクト関連付けには、その設定作業を行うアカウントのCloudプロジェクト編集権限も必要です。団体アカウントが既にプロジェクト所有者の場合はその権限が包含されていますが、運用時の権限範囲を見直してください。

一般担当者にはCloudのOwner/EditorやGAS編集権限を付けません。Web利用者は許可リスト、GASはOAuthとIAMを使う別経路です。[Firestore IAM](https://firebase.google.com/docs/firestore/security/iam)

### OAuth同意画面

1. Cloud Consoleの「Google Auth Platform」（または「OAuth同意画面」）を開きます。
2. アプリ名`yamabiko`、サポートメール、連絡先を登録します。
3. 対象ユーザーを確認します。通常の個人GmailアカウントではInternalを選べないためExternalを使います。Workspaceの場合は組織内利用条件を確認します。
4. Testingで接続試験する場合、テストユーザーに**GASを実行する団体アカウント**を追加します。管理画面のGoogleログインにTesting制限がかかる場合は試験する管理者も追加します。
5. 同意画面で求められるデータアクセス設定と、次章のmanifestのscopeが一致することを確認します。Firebaseが作ったOAuthクライアントを削除・流用したり、GAS用のclient secretをソースに埋め込んだりしません。

Testing状態のExternal OAuthでは、基本プロフィール以外のscopeを含むrefresh tokenに7日間の有効期限が適用されるケースがあります。長期の無人運用をTestingのまま保証しません。本番公開状態・検証要否・再認可を実プロジェクトで確認します。[OAuthと有効期限](https://developers.google.com/identity/protocols/oauth2)、[Apps ScriptのOAuth検証](https://developers.google.com/apps-script/guides/client-verification)

**完了の目安：** Gmail/Firestore APIが有効、団体アカウントに必要権限があり、OAuthの対象・試験ユーザーが分かる。

## 6. 団体アカウントでGASを作る

1. 団体アカウント専用のブラウザプロフィール等でApps Scriptを開きます。複数アカウントを使う場合、右上のアカウントを必ず確認します。
2. 「新しいプロジェクト」を作り、名前を`yamabiko-worker`にします。
3. 左の歯車「プロジェクトの設定」→Google Cloud Platformプロジェクトの変更を開き、3章で控えた**数字のプロジェクト番号**を入力して関連付けます。
4. 同じ設定画面でScript IDを控え、タイムゾーンを`Asia/Tokyo`にします。「エディタでappsscript.jsonマニフェストファイルを表示する」を有効にします。
5. まだトリガーは作成せず、Webアプリとしてもデプロイしません。

標準Cloudプロジェクトへ切り替えると再認可が必要になることがあります。切り替え条件は[Apps ScriptのCloudプロジェクト](https://developers.google.com/apps-script/guides/cloud-platform-projects)を参照してください。

**ここまで準備できれば、環境の骨組みは完成です。** プロジェクトID・番号・Web設定・Script ID・初期管理者を非公開メモに揃えて、次の接続試験に進めます。

## 7. RulesとGASコードを配置する

この章以降は外部環境への変更を行うコマンドです。対象プロジェクトを確認して実行します。実際のIDを`ここを実際のプロジェクトIDに置き換える`の部分へ入れてください。`demo-yamabiko`はEmulator専用で、本番には使いません。

```sh
export YAMABIKO_PROJECT_ID='ここを実際のプロジェクトIDに置き換える'
mise exec -- pnpm exec firebase login
mise exec -- pnpm exec firebase projects:list
mise exec -- pnpm exec firebase deploy --only firestore:rules,firestore:indexes --project "$YAMABIKO_PROJECT_ID"
mise exec -- pnpm --filter @yamabiko/gas build
```

`projects:list`に対象IDがあることを確認します。`firebase init`は不要です。リポジトリのfirebase.jsonやRulesを初期テンプレートで上書きしないでください。

初心者向けにはApps Scriptエディタへのコピーで配置できます。

1. 手元の`apps/gas/dist/Code.js`をテキストエディタで開き、内容全体をGASの`Code.gs`へ置き換えて保存します。TypeScriptソースや`index.ts`を貼るのではありません。
2. `apps/gas/dist/appsscript.json`の内容で、GASの`appsscript.json`を置き換えて保存します。
3. GASエディタ上部の関数一覧に`checkEnvironment`、`initializeStorage`、`runWorker`が出ることを確認します。

manifestのscopeはGmail読み取り・送信、Firestoreアクセス、外部HTTP通信、Vertex AI用`cloud-platform`です。scope追加後は団体アカウントで再認可してください。実送信は既定無効で、末尾の自動返信準備手順で別途設定します。claspによる自動配置はこのマニュアルの必須手順にしていません。

## 8. Script Propertiesを設定し、初期化する

GASの「プロジェクトの設定」→「スクリプト プロパティ」→「追加」で次を登録します。値に引用符は付けません。

| プロパティ | 設定値 |
|---|---|
| WORKER_MODE | `ingest`（`mock`または未設定では実処理なし） |
| DRY_RUN | `true`（小文字。現実装はfalseを拒否） |
| GCP_PROJECT_ID | プロジェクトID。数字の番号ではない |
| ORGANIZATION_EMAIL | 実際に問い合わせを受信する団体メール |
| INITIAL_ADMIN_EMAIL | 管理画面の最初の管理者のGoogleメール |
| INITIAL_ADMIN_NAME | 管理画面で使う表示名 |
| GEMINI_ENABLED | `false`（初期値）。AI分類を明示的に使う場合だけ`true` |
| GEMINI_MODEL_ID | `gemini-3.1-flash-lite` |
| GEMINI_LOCATION | `global` |
| GEMINI_MIN_CONFIDENCE | `0.9` |

DRY_RUN=trueでも、ingestは**実メールを読み、Firestoreに本文を保存**します。また、GEMINI_ENABLED=trueならGeminiの実APIを呼び出し、従量課金が発生します。DRY_RUNはAI呼び出しを止めません。Geminiの有効化はVertex API・IAM・予算通知を確認し、管理下テストメールで実行するときだけ行ってください。架空データだけで練習する場合はローカルEmulatorを使います。

1. `checkEnvironment`を選び「実行」。認可画面では団体アカウントを選び、作成したアプリとscopeを確認して認可します。未確認アプリ画面が出た場合は、プロジェクト・作成者・scopeが自分のものか確認し、不明なら進めずOAuth設定を見直します。
2. 実行ログの結果が`CONNECTED`、`mailboxMatches:true`になることを確認します。初期化前は`initialized:false`で正常です。
3. 初回だけ`initializeStorage`を実行します。`INITIALIZED`が出れば成功です。初期管理者、30通上限、当日のカウンタ、Gmail履歴の開始位置を同時に作成します。
4. 再度`checkEnvironment`を実行し、`initialized:true`を確認します。

初期化時刻より前のメールは取り込みません。初期化を繰り返すと`ALREADY_INITIALIZED`で止まり、件数を0へ戻しません。テストに失敗したからといってコレクションを削除して初期化し直さないでください。設定済み環境を移行する場合は別途移行手順が必要です。

**完了の目安：** Firestoreの`settings/automation`、`workerState/sync`、`access/管理者メール`等が作成され、上限30・自動返信falseになっている。`boundUid`は初回ログインまではnullで正常です。

## 9. 管理画面を配置する

`apps/web/.env.example`を`apps/web/.env`へコピーします。`.env`はGitへ登録されません。内容を次のように設定します。

```dotenv
NUXT_PUBLIC_FIREBASE_MODE=firebase
NUXT_PUBLIC_FIREBASE_API_KEY=FirebaseのWeb設定のapiKey
NUXT_PUBLIC_FIREBASE_AUTH_DOMAIN=FirebaseのWeb設定のauthDomain
NUXT_PUBLIC_FIREBASE_PROJECT_ID=実際のプロジェクトID
```

```sh
mise exec -- pnpm --filter @yamabiko/web build
mise exec -- pnpm exec firebase deploy --only hosting --project "$YAMABIKO_PROJECT_ID"
```

表示されたHosting URLを開きます。ルートは`/workspace`へ移動します。「Googleでログイン」で初期管理者を選び、ADMIN表示と受信状態を確認してください。初回ログイン時にUIDと監査が同時に保存されます。未登録のアカウントはログインできても業務データを閲覧できません。

設定は**ビルド時に画面へ埋め込まれる**ため、`.env`変更後は再ビルド・再配置が必要です。Nuxtのサーバー実行やFirebase App Hostingは使いません。[Firebase Hosting](https://firebase.google.com/docs/hosting/quickstart)

## 10. 手動で受信を確認してから定期実行する

最初はトリガーを作らず、管理下の送信元から団体アカウントへ、架空の問い合わせ本文で1通送ってください。これは管理者が自分で行うテストであり、yamabikoからの返信送信ではありません。

1. 初期化後に届いたメールを対象に、団体アカウントで`runWorker`を手動実行します。
2. 実行ログが`ERROR`ではなく、`completed`が増えていることを確認します。`YIELDED`は上限付きの1回の実行が終わった結果で、失敗とは限りません。
3. 初期設定のGemini無効状態では管理画面に件名が表示され、Firestoreの`messages`は`REVIEW_REQUIRED`になります。AIを有効にした管理下テストでは、分類結果・要約または確認理由が表示されることも確認します。いずれの場合も自動返信・手動返信は行いません。
4. 同じメールしかない状態で再実行し、予約数が増えないことを確認します。
5. 接続試験結果（日時・成功した項目・残るエラーコード）を非公開の運用記録へ残します。実本文やtokenはログに貼りません。

読み取り運用を開始する段階で、GAS左メニューの「トリガー」→追加から`runWorker`、イベントのソース「時間主導型」、分ベース「5分おき」を選びます。**団体アカウント本人が作成**し、同じ関数のトリガーが重複していないことを確認します。トリガーは作成者の権限で動きます。[インストール型トリガー](https://developers.google.com/apps-script/guides/triggers/installable)

通常の反映は30分以内を目標としますが、上限や権限の判定を30分遅らせることはありません。30通到達後の日跨ぎ・31通目の検出では停止を維持します。管理者が理由付きで再開依頼を保存すると、ワーカーが最大5件ずつ確認して適用します。当日30通使用済みなら再開しても追加枠は作れません。

**止め方：** トリガーを削除するか、Script PropertiesのWORKER_MODEを`mock`にします。進行中の1回は即時キャンセルされない場合があります。Gmailの受信そのものは止まりません。カウンタ・予約・historyIdを手動で0や最新値へ書き換えて復旧しないでください。

### 既存の受信環境へGemini分類だけを追加する

受信と画面表示が動いている環境では、`initializeStorage`を再実行しません。

1. 既存の`runWorker`トリガーを一時停止し、現在のScript Propertiesを非公開の運用記録で確認します。
2. 同じCloudプロジェクトでVertex AI APIを有効化し、団体アカウントのVertex AI User権限を確認します。
3. 今回のブランチをビルドし、GASのCode.gsとappsscript.jsonを更新します。画面の分類表示も使う場合はWebを再ビルド・配置します。
4. `GEMINI_ENABLED=false`のまま団体アカウントで`checkEnvironment`を実行し、追加scopeを再認可します。この関数はGeminiの実API疎通試験ではありません。
5. 管理下のテスト時だけ`GEMINI_ENABLED=true`にし、新しい架空の問い合わせメールを1通受信して`runWorker`を手動実行します。既存の保存済みメールは自動で再分類されません。
6. 問い合わせのカテゴリ・要約と、メール詳細のAI判定を確認します。曖昧な内容は確認待ちになること、`dailyAiUsage`のattemptsが1回増えること、再実行で同じメールのAIを再呼出ししないことを確認します。
7. 失敗時は`GEMINI_ENABLED=false`に戻し、表示された確認理由とAPI/IAM設定を確認します。確認できた設定で5分トリガーを再開します。メール送信機能はまだありません。

AI無効中やエラー時に保存したメールの手動再分類機能は未実装です。再試験は新規テストメールを使い、既存の予約やメッセージを削除して再呼出しさせないでください。

## 11. よくあるつまずき

| 症状・コード | 確認すること |
|---|---|
| `mise` / `pnpm`が見つからない | インストール後の新しいターミナルか。プロジェクト内で`mise exec --`を付けているか |
| Firebase CLIに対象が出ない | `firebase login`した管理者とCloud権限、プロジェクトID |
| GASのプロジェクト変更ができない | 入力は数字の番号か、OAuth同意画面を設定したか、変更する人にプロジェクト編集権限があるか |
| `MAILBOX_MISMATCH` | GAS実行者・トリガー作成者のGoogleアカウントとORGANIZATION_EMAILが一致するか |
| `FIRESTORE_HTTP_403` | APIが有効か、団体アカウントにDatastore Userがあるか、manifest反映後に再認可したか |
| `GMAIL_HTTP_403` | Gmail API、OAuth対象ユーザー、Gmail読み取りscopeを確認 |
| `WORKER_FAILED` | Script Propertiesのキー/値、大文字小文字、DB初期化状況、コピーしたコードとmanifestの版を確認。エラーを消す目的でRulesを公開しない |
| `ALREADY_INITIALIZED` | 初期化済み。再実行せず`checkEnvironment`へ進む |
| `auth/unauthorized-domain`相当でログイン失敗 | 実際に開いたドメインがAuthenticationの承認済みドメインにあるか |
| ログイン後「利用権限がありません」 | `access/{Googleメール}`のactive/role/boundUid、初期管理者のアカウントを確認。UIDを安易にnullへ戻さない |
| 「接続は無効です」 | `.env`のmode、配置先、設定後の再ビルドを確認 |
| `PAUSED` | 停止理由と当日の件数を確認。翌日も自動解除されないのは仕様 |
| `HISTORY_EXPIRED` / `HISTORY_PAGE_TOO_LARGE` / `MESSAGE_UNAVAILABLE` | 履歴回復・削除済みメール・巨大履歴の専用復旧は未実装。トリガーを止め、管理者/開発担当へコードを伝える。履歴を飛ばさず、同じ再開を繰り返さない |
| 数日後に認可が失効 | OAuth Testing期限や権限変更を確認。団体アカウントで再認可し、本番運用条件を見直す |

HTMLしかないメールは本文を実行せず`PLAIN_TEXT_UNAVAILABLE`、大きすぎる本文は`BODY_TOO_LARGE`として確認待ちにします。添付取得・HTMLのテキスト変換、history失効時の上限付き再同期は次段階です。一般利用者の追加/権限変更画面、AI・返信・通知・月次もまだ完成していません。

## 12. 完了チェックと引き継ぎ

- [ ] 同じプロジェクトにFirebase・Cloud・GASを関連付けた
- [ ] 課金先、通知予算、責任者が分かる
- [ ] Firestoreは指定のedition/mode/ID/リージョンで作成した
- [ ] GoogleログインとWeb設定を登録した
- [ ] Gmail/Firestore APIと団体アカウントのIAMを確認した
- [ ] OAuthの対象・公開状態・認可期限を記録した
- [ ] Rules、ビルド済みGASコード、manifestを配置した
- [ ] 初期化と管理者ログインを確認した
- [ ] 架空の1通で手動受信・重複防止を確認した
- [ ] 読み取り運用開始時に団体アカウントで5分トリガーを1つ作った
- [ ] WORKER_MODE=mockへの停止方法を担当者へ伝えた
- [ ] 本番送信・AI有効化は別作業として残してある

実値を入れた設定票、請求責任者、再認可の担当者、確認日を団体の非公開保管場所で管理してください。

## 返信下書き・管理画面更新の導入

この段階で追加のGoogle APIやGASの送信権限は不要です。下書きはGmailの下書きではなく、yamabikoのFirestoreへ本人専用に保存します。GASの`DRY_RUN=true`と現在の送信無効設定を維持してください。

1. この変更を含むコードを取得し、これまでと同じ本番用Firebase設定でWebをビルドします。
2. 先に新しいFirestore Rulesを配置し、その後Hostingを更新します。既存の配置手順のproject指定を確認してください。古いRulesでは下書き保存が拒否されます。下書き用コレクションの事前作成やindex追加は不要です。
3. ADMINまたはOPERATORでログインし、問い合わせの「詳細を見る」→「返信本文」を入力→「下書きを保存」を押します。詳細を閉じて開き直し、復元を確認します。
4. 「本文をプレビュー」で改行を含む本文を確認します。この操作では送信されません。送信機能は後続の更新で追加します。
5. VIEWERでは編集欄が表示されないことを確認します。下書きは別の管理者アカウントにも公開されません。

新しいやり取りがある場合は履歴を読み、「最新のやり取りを確認しました」を押して保存します。別タブで下書きが更新された場合は、必要な入力を確保してから詳細を閉じ、保存済みを読み直してください。問い合わせのversionが欠損している古い手動作成データでは保存できません。通常の受信ワーカーが保存する問い合わせにはversionがあります。

本番への配置と実アカウントでの確認は今回のローカル試験には含みません。

## 例会案内テンプレートの自動返信を準備する

この節は新しい自動返信コードを配置する場合の手順です。過去の「送信機能は未実装」という記述は手動返信画面についての段階説明で、現在の自動返信仕様は[auto-reply.md](auto-reply.md)を参照してください。ここに記載したことは本番への配置・実送信を実施したことではありません。

### 1. コードと権限を更新する

1. 新しいコードでWeb/GASをビルドします。Firestore Rules、Web、GASの3つを同じ版に更新します。
2. GASのmanifestに`gmail.send`が追加されています。団体アカウントで再認可します。一般担当者にはGmailの認可を要求しません。
3. Script Propertiesを次の値にします。

| 名前 | 準備時の値 |
|---|---|
| `WORKER_MODE` | `ingest` |
| `DRY_RUN` | `true` |
| `MAIL_SEND_ENABLED` | `false` |
| `AUTO_REPLY_ENABLED` | `false` |
| `GEMINI_ENABLED` | Gemini接続PoCが済んでから`true` |

projectId、団体アドレスなど既存の設定は維持します。`DRY_RUN=false`にするだけでは起動しないようになっています。実Gmailへの送信許可を追加したことと、実際に送信を有効にすることは別です。

### 2. 既存環境の送信予算を初期化する

既存環境ではGASの関数一覧から`initializeReplyStorage`を選び、団体アカウントで**一度だけ**実行します。`REPLY_BUDGET_INITIALIZED`なら完了です。`workerState/outboundBudget`と当日分の`dailyOutboundUsage`を作ります。

新規に`initializeStorage`で初期化する環境には送信予算も作成されるため、この追加操作は不要です。既に存在する場合は`ALREADY_INITIALIZED`で止まり、使用数をリセットしません。既存の受信設定を消したり、`initializeStorage`を再実行したりしないでください。予算文書を削除して枠を戻す運用は禁止です。

### 3. 文面と当月の日程を登録する

管理者でログインし「自動返信テンプレート・毎月の例会日程」を開きます。初期例文はそのまま送信される設定ではありません。

- 当月の「適用月」と未来の「例会開始日時」をJSTで入力します。
- 会員数・創立年数などを確認し、必要な修正を行います。
- 判定プロンプトは年齢60歳以下・登山経験あり・入会/体験/例会見学希望という固定条件に補足します。条件を緩める指定は無効です。
- 「差し込みを確認」で氏名・日付・曜日・時刻を確認してから承認し、テンプレートの有効化にチェックして保存します。

月が変わったら適用月と日程を更新し、再承認してください。古い日時のままでは自動送信されず確認待ちになります。日程のGoogleカレンダー取得は[Issue #5](https://github.com/greentea555/yamabiko/issues/5)の将来対応です。

### 4. 実送信なしで確認する

`DRY_RUN=true`・`MAIL_SEND_ENABLED=false`を維持し、`AUTO_REPLY_ENABLED=true`にします。通常の受信停止・30通上限も維持されます。管理下の送信元から、本人氏名・明確な年齢・登山経験・希望が記載された架空メールを**新規スレッドで**送ります。

`runWorker`後に問い合わせ詳細の自動返信表示が「送信テスト完了（実送信なし）」になるか確認します。権限のある技術管理者はFirestoreの`outbox/auto-{messageId}`で確定本文・to/from・templateVersionも確認します。これは個人情報を含む文書なので、ログや公開Issueへ貼り付けないでください。

DRY_RUNでも受信・Gemini APIの利用は発生します。実送信・送信宛先枠の消費はありません。既存の問い合わせや既存スレッドへの追加メールでテストしても自動返信予約は作りません。

### 5. 管理下宛先での送信PoCと運用開始

実送信を行うと決めた管理責任者だけが`MAIL_SEND_ENABLED=true`、`DRY_RUN=false`へ変更します。最初は管理下テスト環境で、一般の問い合わせが流入しない状態で確認します。このコードには任意のテスト宛先へ転送する仕組みを設けていないため、一般メールをテスト送信先に転送して確認しないでください。

新しい問い合わせでFrom/Reply-Toが団体アドレス、元スレッドに返信が残ること、SentとDBのSENTが一致することを確認します。過去のDRY_RUN依頼は送信しません。自動返信を止めるときは`AUTO_REPLY_ENABLED=false`、すべての実送信を止めるときは`DRY_RUN=true`に戻します。

「送信結果不明」は送信済みの可能性があります。最大3回、30分以上の間隔でSentを照合します。解消しない場合は管理責任者がGmail原本を確認し、証拠がない状態で再送しません。元ジョブ・pendingSendId・日次使用数を削除して再実行しないでください。手動の結果確定・再送UIは未実装です。
