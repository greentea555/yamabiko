# データ・処理設計

## 1. 基本方針

日時保存はUTCのFirestore Timestamp、日・月の予算キーは明示的にAsia/Tokyoから算出する。`schemaVersion`を持ち、業務更新対象には`version`、`updatedAt`、`lastAuditId`を付ける。メールIDはGmail内部messageIdとRFC Message-IDを別フィールドにする。

Firestoreに本文配列を無制限に積まず、メッセージを分離する。本文・要約・長い理由の不要なインデックスを無効化する。ドメイン層はFirestore TimestampやGAS型に依存せず、アダプターで変換する。

## 2. 主なコレクション

| パス | 項目 | 所有する処理 |
|---|---|---|
| `access/{verifiedEmail}` | role、active、boundUid、displayName、version、lastAuditId | 管理者。初回本人紐付けだけ限定許可 |
| `directory/{uid}` | displayName、active | 利用者管理と原子的に同期。個人メールは非公開 |
| `adminControl/current` | activeAdminCount、version | 管理者変更時の整合性維持 |
| `inquiries/{threadId}` | senderEmail、senderName、subject、category、aiCategory、summary、status、assigneeUid、firstReceivedAt、lastInboundAt、lastOutboundAt、firstResponseAt、needsReview、needsReviewSince、reviewReasons、autoReplyState、pendingSendId、version | GAS。担当者の更新可能項目を限定 |
| `messages/{messageId}` | inquiryId、direction、internalDate、textBody、aiResult、aiUsage、reviewReason、reviewReasons、excludedReason、outboxId、templateVersion、processingState | GAS |
| `inquiries/{id}/notes/{uuid}` | authorUid、text、createdAt | 担当者は追加のみ、訂正は追記 |
| `drafts/{uid_inquiryId}` | ownerUid、inquiryId、body、baseVersion、revision、updatedAt、lastAuditId | 本人（ADMIN/OPERATOR） |
| `leases/{inquiryId}` | ownerUid、expiresAt、baseVersion | 担当者の期限付き編集表示 |
| `outbox/{requestId}` | inquiryId、kind、actorUid、actorEmail、body、baseVersion、replyToMessageId、state、attemptId、rfcMessageId、gmailMessageId、createdAt、errorCode | 担当者は手動依頼作成だけ、GASが処理 |
| `aiJobs/{jobId}` | mode、inquiryId、actorUid、draft、baseVersion、state、result、attemptCount、nextAttemptAt | 担当者が文案・校正依頼、GASが結果 |
| `templates/{templateId}` | title、body、category、version、approvedForAutoReply、updatedBy、updatedAt | 管理者 |
| `settings/public` | organizationName、email、websiteUrl、signature、timezone | 管理者 |
| `settings/automation` | autoReplyEnabled、autoCategories、minConfidence、senderCooldownHours、activationAt、modelId、location、reportSchedule、retentionDays、limits | 管理者 |
| `settings/notifications` | recipients、conditions | 管理者のみ閲覧・更新 |
| `workerState/sync` | historyId、pageCursor、lastCompleteSyncAt、workerHeartbeatAt、phase | GAS |
| `processingControl/inbound` | state、reason、pauseEventId、version、dayKey、limitSnapshot、pausedAt、resumeAt、autoReplySuppressedUntil | GASのみ書込 |
| `dailyUsage/{YYYY-MM-DD}` | inboundReserved、outboundRecipientsReserved、discoveryCandidates、historyEvents | GASのみ書込 |
| `dailyAiUsage/{YYYY-MM-DD}` | attempts、promptTokens、outputTokens | GASのみ書込。分類呼び出し前にattemptを原子的予約 |
| `inboundReservations/{messageId}` | dayKey、reservedAt、sourceReceivedAt、threadId、state、suppressAutoReply、bodyAttempts、aiState、aiDayKey | GASのみ書込 |
| `aiUsage/{YYYY-MM}` | reservedCost、settledCost、priceVersion、currencyAssumption | GASのみ書込 |
| `aiAttempts/{attemptId}` | jobId、dayKey、monthKey、reservedCost、usage、state | GASのみ書込 |
| `controlRequests/{uuid}` | actorUid、action、pauseEventId、expectedVersion、resumeMode、reason、state、createdAt | 管理者が作成、GASが反映 |
| `pauseEvents/{uuid}` | reason、dayKey、limit、count、firstDeferredId、startedAt、resolvedAt、resumeMode | GAS |
| `coverageGaps/{uuid}` | startAt、endAt、reason、recoveryState、resolvedAt | GAS。未取り込み範囲と対象外区間 |
| `senderLimits/{senderHash}` | lastAutoSentAt、reservedRequestId、windowCount | GAS |
| `auditEvents/{uuid}` | actor、action、target、before/afterの必要差分、at、requestId、targetVersion | 検証済み作成のみ。更新・削除不可 |
| `reports/{YYYY-MM}` | range、metrics、previousMetrics、trend12Months、analysis、coverage、activeRevision、generatedAt、mailState | GAS |
| `reports/{month}/revisions/{revision}` | 確定数値・生成条件・改訂理由 | GAS。過去版を上書きしない |
| `reports/{month}/items/{inquiryId_revision}` | 受付日、氏名、カテゴリ、要約、担当、月末状態、リンク | GAS |
| `notificationJobs/{dedupeKey}` | kind、pauseEventIdまたはinquiryId、recipient参照、state、attemptId、sentAt | GAS |

`dailyUsage`はクライアントに書かせない。画面には件数・停止理由・稼働状態を絞った読取ビューを公開する。通知宛先や内部制御情報を一般利用者に公開しない。

## 3. 状態を分離する

| 項目 | 値 |
|---|---|
| 問い合わせstatus | NEW、AUTO_REPLIED、IN_PROGRESS、WAITING、DONE、NO_ACTION |
| reviewReasons例 | LOW_CONFIDENCE、AMBIGUOUS_CONTENT、MISSING_CONTEXT、AI_DISABLED、AI_ERROR、AI_RESULT_UNKNOWN、INVALID_AI_OUTPUT、AI_INPUT_TOO_LARGE、AI_BUDGET_EXHAUSTED、UNSAFE_RECIPIENT、TEMPLATE_NOT_READY、BACKLOG_IMPORT |
| 受信予約state | RESERVED、PROCESSING、COMPLETED、EXCLUDED、REVIEW_REQUIRED |
| AI分類試行state | ATTEMPTED、FAILED、UNKNOWN、COMPLETED。ATTEMPTEDの再開時は再呼び出しせず確認待ち |
| 自動返信状態 | NOT_REQUESTED、QUEUED、HELD、SENT、FAILED、UNKNOWN、DRY_RUN、CANCELLED |
| 送信依頼state | QUEUED、HELD、SENDING、SENT、FAILED、UNKNOWN、DRY_RUN、CANCELLED |
| AIジョブstate | QUEUED、RUNNING、SUCCEEDED、FAILED、BUDGET_BLOCKED、CANCELLED |
| 制御依頼state | REQUESTED、APPLIED、REJECTED |

受信予約のCOMPLETEDは「処理が記録された」であり、自動返信成功を意味しない。DRY_RUNは実際のSENTへ後から自動変換しない。AIのUNKNOWNカテゴリと、送信のUNKNOWN状態はUI文言も区別する。

相手からの追加返信は問い合わせをNEW・needsReview=trueへ戻す。担当者は維持し、自動返信済みの事実を消さない。内部メモだけの更新でneedsReviewSinceをリセットしない。

## 4. 冪等性・同期

- `messages/{messageId}`と`inboundReservations/{messageId}`で受信と予約を一意化する。
- Gmail historyを通常経路とし、ページ全体を安全に処理してからチェックポイントを進める。途中終了時は同じページを再処理しても予約・本文・送信が重複しない。
- history失効時の再走査にも探索上限を適用する。未完了の範囲を捨てて最新時刻へ進めない。対象外区間への切替は管理者の明示操作のみ。
- 自動返信requestIdはthreadIdから決定し、テンプレート変更で別IDを作らない。
- 手動返信requestIdはプレビュー確認時に一度生成し、通信再試行時は同じIDを再利用する。
- 月次生成は月単位、配信は月・版・受信者単位、停止通知は停止イベント・受信者単位で一意化する。

## 5. 送信と復旧

Firestoreトランザクションで送信予約と宛先数予算を確保する。権限、最新version、Gmail最新状態、送信元、宛先、本文、停止・DRY_RUNを確認してからGmail APIを呼ぶ。手動の送信依頼にto/cc/bcc/fromを許可しない。通知・月次の宛先は別の管理者設定から解決する。

同じ問い合わせの送信は`pendingSendId`とversionで直列化する。編集leaseは他の編集者の表示用であり、送信排他の唯一の根拠にしない。lease失効だけで結果不明メールを再送しない。

送信前にattemptId、確定本文、照合用RFC Message-IDを保存し、Gmail APIの返したmessageIdを確定保存する。RFC Message-IDは照合材料でありGmailの重複送信防止キーではない。

| 障害 | 処理 |
|---|---|
| 外部送信前の入力・権限不備 | HELDまたはCANCELLED、理由を表示 |
| 送信されていないことが確定した失敗 | FAILED。担当者が確認して上限付きで再試行 |
| タイムアウト・応答欠落・実行終了 | UNKNOWN。自動再送しない |
| Gmail成功後のDB更新失敗 | Sentとthreadを照合し、見つかればSENTを復元 |
| Sentに見つからず証拠不足 | UNKNOWN維持。不在だけで未送信と断定しない |

Gmail送信とDB更新は原子的にできないためexactly-onceを保証しない。復旧は二重送信回避を優先する。手動再試行でも元のattemptとの関連を残す。

## 6. インデックス・サイズ・保存

初期のクエリ候補は`inquiries(firstReceivedAt)`、`inquiries(status, needsReviewSince)`、`messages(inquiryId, internalDate)`、`messages(direction, internalDate)`、`outbox(state, createdAt)`、`aiJobs(state, nextAttemptAt)`。クエリを確定した時点でindexesをコード管理する。

本文上限は100KiBのUTF-8 byte数を仮値とする。切り詰めた本文はフラグを付け、自動返信せず確認待ち。要約の100文字はUnicodeコードポイントで数える。レポート明細を親ドキュメントに全件配列として格納しない。

保存期限は[設定表](operations.md)を参照。削除後の再取り込みを防ぐmessageIdと送信済み印の最小tombstoneは、Gmailの同期・再走査対象として残る間は保持する。メール本文・氏名・宛先をtombstoneに含めない。監査の期限削除は信頼されたGASの保守処理だけが実行し、通常のアプリ権限には与えない。

期限削除・改訂・欠測解消は小分け処理する。既存の未処理予約を削除しない。個人情報の削除対象には下書き・AIジョブ・月次明細も含める。Gmail原本・受信者に配信済みのレポートは別の保存先として運用手順に明記する。


## 認証・受信枠の実装済みスキーマ（2026-12-13）

以下は現段階の実装との対応。未実装の業務データを含む上記設計全体の完成を意味しない。

| 文書 | 実装する主要フィールド |
|---|---|
| `access/{email}` | active, role, boundUid（初回null）, displayName, version。初回紐付け時にupdatedAt/lastAuditIdを追加 |
| `settings/automation` | dailyInboundLimit（1〜100、初期30）, activationAt |
| `processingControl/inbound` | state, dayKey, version, pauseEventId, reason, autoReplySuppressedUntil, skipBefore |
| `dailyUsage/{JST日付}` | reservedCount。欠損を0扱いできるのは制御日より後の新しい日だけ |
| `inboundReservations/{messageId}` | threadId, dayKey, reservedAt, sourceReceivedAt, state=RESERVED, suppressAutoReply |
| `systemStatus/inbound` | 制御状態とreservedCount/dailyInboundLimit/updatedAtの閲覧用写し |
| `controlRequests/{id}` | actorUid, actorEmail, action=RESUME, pauseEventId, expectedVersion, resumeMode=BACKLOG/SKIP, reason, state, createdAt。適用時にresult/processedAtを追加 |
| `pauseEvents/{id}` | reason, startedAt, version。再開時にresumedAt/resumeMode等を追記 |
| `coverageGaps/{id}` | startedAt, endedAt, mode。Gmail history基準は同期実装時に追加 |
| `auditEvents/{id}` | UID紐付け、停止、再開の監査。対応更新と原子的に作成 |

日時はFirestore Timestamp。ワーカーのRESTアダプター内ではDateへ変換する。再開で既存予約は消さず、外部処理直前の権限判定で停止前の予約にも自動返信抑止を適用する。SKIPの時刻フィルターは保存済み予約に適用せず、未予約候補だけを除外する。

RESTは[batchGet](https://firebase.google.com/docs/firestore/reference/rest/v1/projects.databases.documents/batchGet)にtransactionを渡して読み、commitでまとめて確定する。競合は最大5回、コミット応答不明は盲目的に再実行せず呼出元へ失敗を返す。GAS UrlFetchAppへの接続と実環境のIAM検証は次段階。


## 受信同期の実装（2026-12-13）

- `workerState/sync`：historyId、pageToken、pending（ids/index/historyId/nextPageToken）、version、budgetDay。ページ取得後にpendingを保存し、各候補の保存後にindexを進める。ページ完了時だけ履歴チェックポイントを進める。
- `discoveryUsage/{JST日付}`：pageAttempts（最大576）、historyEvents（最大2000、各回25を事前予約し成功時だけ実件数へ精算）、candidateAttempts（最大1000）。失敗時の履歴予約とAPI呼出し回数は返却しない。受信30通とは別の探索上限。
- `inboundReservations/{messageId}`：bodyAttempts（最大2）、state、completedAtを追加。保存済みメッセージは本文取得せず次へ進む。
- `messages/{messageId}`：inquiryId、direction、internalDate、subject、textBody、processingState、reviewReason、aiResult、aiUsage、suppressAutoReply、schemaVersion。AI結果はZod schemaで検証して保存する。
- `inquiries/{threadId}`：追加受信でNEW・needsReviewへ戻し、担当者と既存自動返信状態を維持。分類成功時はaiCategoryとsummaryを保存し、手動カテゴリが未設定/UNKNOWNの場合だけcategoryを補完する。

本文の単一フィールドindexは無効にする。初期化関数はcreateOnlyのトランザクションで制御・枠・同期位置・初期管理者を作り、既存環境を0へ戻さない。

## Gemini受信分類の実装（2026-12-16）

- GASからVertex AI `generateContent`をOAuth/IAMで呼び出す。`GEMINI_ENABLED`の既定値はfalse。モデルID、location、確信度しきい値はGAS Script Propertiesから取得する。
- 入力は件名とplain text本文に限定し、2500 Unicode code pointを超える本文は呼び出さず確認待ちにする。応答はresponseSchemaとdomain Zod schemaの両方で検証する。
- `dailyAiUsage/{YYYY-MM-DD}`でattemptを呼び出し前に予約する。失敗も枠を消費し、prompt/output token usageは結果保存時に加算する。結果不明の`aiState=ATTEMPTED`は再呼び出しせず確認待ちへ進める。
- 分類結果は`messages.aiResult`と`inquiries.aiCategory`に保存する。AIカテゴリは手動カテゴリを上書きしない。確信度不足、曖昧さ、API障害、利用枠超過は`needsReview`を維持する。

Vertex AIの実API・IAM・課金は未確認。本節は実装コードとEmulator/mock試験の範囲であり、本番呼び出しの検証完了を意味しない。

`workerState/aiBudget.dayKey`はAI枠を最後に予約したJST日付。初回または新しい日だけ日次枠を作成し、使用中の日次カウンタが欠損した場合は0として再開せず停止する。AI予約トランザクションでも現在の受信停止状態を再確認する。

## 返信下書きの保存（実装済み）

`drafts/{uid_inquiryId}`は本文最大10,000文字。作成時revision=1、更新ごとに+1。クライアントのトランザクションとRulesの双方で現在のrevisionと問い合わせのbaseVersionを検証する。新着時は入力を保持し、履歴の再確認後にbaseVersionを更新して保存する。別タブの更新を自動上書きしない。

本人のADMIN/OPERATORだけが直接get・保存できる。管理者でも他人の下書きを閲覧できず、一覧取得・削除・任意宛先フィールドを拒否する。空本文の保存で下書きを空にできる。SAVE_DRAFT監査（actorUid、target、前後のrevision、at）を同一トランザクションで作成し、本文は監査に含めない。Rulesは更新と監査を双方から照合する。保存や本文プレビューでoutboxは作成しない。

## テンプレート自動返信の実装

`settings/autoReply`は管理者専用の設定・承認版。`outbox/auto-{messageId}`に元問い合わせ・元受信ID・baseVersion・templateVersion・確定本文を受信保存と同時に作る。送信予約時にfrom/to/threadId/rfcMessageId/inReplyTo/references/attemptId/attemptedAt/dayKeyを追加する。SENT確定時にmessagesへ送信履歴を保存し、問い合わせversionを進める。

`dailyOutboundUsage/{dayKey}.recipients`、`workerState/outboundBudget.dayKey`、`autoReplySenders/{canonicalAddressHex}.reservedAt`で日次枠と24時間間隔を管理。送信者キーは原アドレスを復元できるため個人情報として扱い、ログや監査に載せない。`recoveryPending`で復旧対象を問い合わせ、`reconciliationAttempts`最大3、`lastReconciledAt`で間隔を制御する。単一フィールドのクエリのため複合index追加は不要。詳細は[自動返信仕様](auto-reply.md)。
