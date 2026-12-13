export default defineNuxtConfig({
  ssr: false,
  runtimeConfig: {
    public: {
      firebaseMode: 'mock',
      firebaseApiKey: '',
      firebaseAuthDomain: '',
      firebaseProjectId: '',
    },
  },
  compatibilityDate: '2026-12-13',
  devtools: { enabled: false },
  modules: ['@nuxt/ui'],
  css: ['~/assets/css/main.css'],
  ui: { fonts: false },
  colorMode: { preference: 'light', fallback: 'light' },
  typescript: {
    strict: true,
    tsConfig: {
      compilerOptions: {
        noUncheckedIndexedAccess: true,
        exactOptionalPropertyTypes: true,
      },
    },
  },
  app: {
    head: {
      title: 'yamabiko | お問い合わせ管理',
      htmlAttrs: { lang: 'ja' },
      meta: [{ name: 'robots', content: 'noindex, nofollow' }],
    },
  },
})
