# 公式資料・費用

確認基準日：2026-12-16。以下は設計時に参照した公式資料。実プロジェクトでの検証は未実施。料金・モデル・OAuth・利用枠は有料AIを有効化する前に再確認する。

| 資料 | 確認対象 |
|---|---|
| [Firebase料金プラン](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans) | 請求先登録とBlaze、無料枠 |
| [Firebase料金](https://firebase.google.com/pricing) | Authentication、Firestore、Hosting |
| [Firestore課金](https://firebase.google.com/docs/firestore/pricing) | read/write、保管、無料対象外のバックアップ等 |
| [Hosting利用量と料金](https://firebase.google.com/docs/hosting/usage-quotas-pricing) | 配信・保存、Blaze超過課金 |
| [Firestore REST認証](https://firebase.google.com/docs/firestore/use-rest-api) | Firebase ID tokenとGoogle OAuth |
| [Firestore IAM](https://firebase.google.com/docs/firestore/security/iam) | GAS側の権限経路 |
| [Rulesと認証](https://firebase.google.com/docs/rules/rules-and-auth) | 検証済みメール・UID・権限 |
| [Rules条件](https://firebase.google.com/docs/firestore/security/rules-conditions) | フィールド検証、getAfter、原子的更新 |
| [Firebase API key](https://firebase.google.com/docs/projects/api-keys) | 公開設定と認可の区別 |
| [GASトリガー](https://developers.google.com/apps-script/guides/triggers/installable) | 作成者権限、実行時刻の揺らぎ |
| [GAS割当](https://developers.google.com/apps-script/guides/services/quotas) | 実行時間・送信・UrlFetch等の制限 |
| [ScriptApp](https://developers.google.com/apps-script/reference/script/script-app#getOAuthToken()) | 実行ユーザーのOAuth token |
| [GASのCloudプロジェクト](https://developers.google.com/apps-script/guides/cloud-platform-projects) | 標準プロジェクトとの連携 |
| [OAuth制約](https://developers.google.com/identity/protocols/oauth2) | トークン失効・Testing状態 |
| [Google Auth Platform](https://support.google.com/cloud/answer/15544987?hl=en) | 現行の同意画面・Personal mode等 |
| [Gmail同期](https://developers.google.com/workspace/gmail/api/guides/sync) | history失効時の再同期 |
| [Gmail送信](https://developers.google.com/workspace/gmail/api/guides/sending) | MIME、送信API |
| [Gmailスレッド](https://developers.google.com/workspace/gmail/api/guides/threads) | threadId、References、In-Reply-To、件名 |
| [Gemini 3.1 Flash-Lite](https://docs.cloud.google.com/gemini/platform/models/gemini/3-1-flash-lite) | モデルID、構造化出力 |
| [Vertex AI GenerateContent REST](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/reference/rest/v1/projects.locations.publishers.models/generateContent) | OAuth bearer、API path、必要IAM permission |
| [Vertex AI structured output](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/control-generated-output) | responseMimeTypeとresponseSchema |
| [Vertex AI access control](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/access-control) | `aiplatform.endpoints.predict`と推奨IAM role |
| [Google Cloudモデル料金](https://cloud.google.com/model-garden/pricing) | テキスト入力・出力料金 |
| [生成AIのデータ保持](https://docs.cloud.google.com/gemini/platform/resources/zero-data-retention) | 学習制限とデータ保持条件の違い |
| [Cloud Billing予算](https://docs.cloud.google.com/billing/docs/how-to/budgets) | alerts-onlyは自動停止ではない。spend capはサービス対応確認が必要 |
| [Nuxt静的デプロイ](https://nuxt.com/docs/4.x/getting-started/deployment) | SSRなしの静的配信 |

## 通常負荷の概算

Gemini 3.1 Flash-LiteのGlobal標準テキスト価格を100万tokenあたり入力$0.25、出力$1.50として置いた参考試算。出力には推論分も考慮する。1 USD = 160円、税率10%は計算上の仮定で、実際の請求額とは一致しない場合がある。

| 用途 | 月回数 | 入力 / 出力token（1回） | 月USD |
|---|---:|---:|---:|
| 受信分類 | 60 | 2000 / 300 | 0.057 |
| 文案・校正 | 30 | 2000 / 600 | 0.042 |
| 月次分析 | 1 | 8000 / 1500 | 0.00425 |
| 合計 | 91 | — | 0.10325 |

参考値は税込約18.2円/月、3倍の負荷なら約54.5円/月。これは特定の単価・token量・為替を仮定した概算であり、予算上限や受入条件ではない。Firestore・Hosting・Googleログインは想定規模で無料枠内を見込むが、実利用で確認する。バックアップ等の追加有料機能は含まない。

## 30通上限と月100円の関係

30通/日は安全弁であり、毎日30通を処理しても月100円以内という保証ではない。仮に月900通をすべて上記条件でAI分類すると、分類だけで$0.855、税込参考約150.5円となる。受信上限とは別にAI呼出し数・token上限を設け、実績費用は参考値として記録する。限定PoC後、必要なら管理責任者が月額費用の停止基準を決める。

受信上限はHostingへの大量アクセス、画面のDB再読取、手動AI、他サービスの課金を止めない。1プロジェクト構成では、有限の探索・再試行、上限付きAI、適切なRules、一覧の読み取り制御、料金通知を併用する。

予算アラートは通知であり、単独で請求額を固定しない。日々の単価変更に合わせて細かく再試算するのではなく、有料AIを有効化する前と、実利用の月次確認時に公式料金と実績を見直す。アプリの概算は為替・税・プロバイダー計測遅延まで保証できないため、月100円は目標として運用する。
