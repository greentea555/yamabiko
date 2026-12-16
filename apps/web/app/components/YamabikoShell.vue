<template>
  <div class="app-shell">
    <header class="site-header">
      <div class="brand">
        <span class="brand-mark" aria-hidden="true">山</span>
        <div><strong>yamabiko</strong><span>お問い合わせ管理</span></div>
      </div>
      <div class="header-actions"><slot name="actions" /></div>
    </header>
    <main id="main-content" class="main-content"><slot /></main>
  </div>
</template>
