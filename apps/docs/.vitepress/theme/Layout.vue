<script setup lang="ts">
import DefaultTheme from 'vitepress/theme'
import { withBase } from 'vitepress'
</script>

<template>
  <DefaultTheme.Layout>
    <template #home-hero-image>
      <figure class="request-figure">
        <figcaption>一次项目待办查询</figcaption>
        <ol>
          <li><span>编码助手</span><strong>查看项目待办</strong></li>
          <li><span>MCP 工具</span><code>list_todos</code></li>
          <li><span>本地守护进程</span><strong>读取当前项目的待办</strong></li>
        </ol>
        <a :href="withBase('/guide/architecture')">了解请求路径 <span aria-hidden="true">→</span></a>
      </figure>
    </template>
  </DefaultTheme.Layout>
</template>

<style scoped>
.request-figure {
  position: relative;
  width: min(100%, 22rem);
  margin: 0;
  padding: 1.35rem 1.5rem;
  border: 1px solid var(--loom-line);
  border-radius: 14px;
  background: linear-gradient(145deg, var(--loom-panel) 60%, var(--loom-paper));
  box-shadow: 0 10px 32px rgb(0 0 0 / .06);
  text-align: start;
}
figcaption { font-weight: 650; }
ol { margin: 1rem 0; padding-inline-start: 1.15rem; list-style: none; }
li { position: relative; display: grid; gap: .125rem; padding: 0 0 .9rem .85rem; border-inline-start: 1px solid var(--loom-leaf-line); }
li:last-child { border-color: transparent; padding-bottom: 0; }
li::before {
  content: ''; position: absolute; inset: .32rem auto auto -.26rem;
  width: .48rem; height: .48rem; border: 2px solid var(--loom-leaf);
  border-radius: 100%; background: var(--loom-panel);
}
li span { color: var(--loom-muted); font-size: .75rem; line-height: 1rem; }
li strong, li code { font-size: .95rem; font-weight: 550; line-height: 1.45; }
code { font-family: var(--loom-mono); }
a { color: var(--loom-leaf); font-size: .875rem; font-weight: 600; }
a:hover { text-decoration: underline; }
@media (prefers-reduced-motion: no-preference) {
  li { animation: request-step 200ms ease-out backwards; }
  li:nth-child(2) { animation-delay: 45ms; }
  li:nth-child(3) { animation-delay: 90ms; }
}
@keyframes request-step { from { opacity: .7; transform: translateX(-4px); } }
</style>
