<script setup lang="ts">
import DefaultTheme from 'vitepress/theme'
import { useData, withBase } from 'vitepress'
const { frontmatter } = useData()
</script>

<template>
  <DefaultTheme.Layout>
    <template #home-features-before>
      <nav v-if="frontmatter.guides" class="home-guides VPFeatures" aria-label="按使用场景查阅">
        <a v-for="(guide, index) in frontmatter.guides" :key="guide.link" :href="withBase(guide.link)"
          :aria-labelledby="'guide-title-' + index" class="guide VPFeature item">
          <h2 :id="'guide-title-' + index">{{ guide.title }}</h2>
          <p>{{ guide.details }}</p>
          <span>{{ guide.linkText }} <span class="link-text-icon" aria-hidden="true">→</span></span>
        </a>
      </nav>
    </template>
    <template #home-hero-image>
      <figure class="request-figure">
        <figcaption>首次连接 · 核对同一条任务</figcaption>
        <ol>
          <li><span>确认在线，核对项目绝对路径</span><code>get_daemon_status</code></li>
          <li><span>在 Agent 中读回待办编号和标题</span><code>list_todos</code></li>
          <li><span>在项目根目录交叉验证</span><code>shadow-check todo --strict</code></li>
        </ol>
        <a :href="withBase('/guide/ai-agents.html')">验证 Agent 接入 <span aria-hidden="true">→</span></a>
      </figure>
    </template>
  </DefaultTheme.Layout>
</template>

<style scoped>
.home-guides { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 16rem), 1fr)); gap: 1rem; max-width: 1152px; margin: auto; padding: 0 24px; }
@media (min-width: 960px) {
  .home-guides { width: calc(100% - 128px); padding: 0; }
}
.guide { display: grid; align-content: start; gap: .6rem; padding: 24px; border: 1px solid var(--loom-line); border-radius: 12px; background: var(--loom-panel); }
.guide h2 { color: var(--vp-c-text-1); font-weight: 600; font-size: 1rem; }
.guide p { color: var(--vp-c-text-2); font-weight: 400; }
.guide:hover, .guide:focus-visible { border-color: var(--loom-leaf); text-decoration: none; }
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
li code { font-family: var(--loom-mono); font-size: .95rem; font-weight: 550; line-height: 1.45; overflow-wrap: anywhere; }
a { color: var(--loom-leaf); font-size: .875rem; font-weight: 600; }
a:hover { text-decoration: underline; }
@media (prefers-reduced-motion: no-preference) {
  li { animation: request-step 200ms ease-out backwards; }
  li:nth-child(2) { animation-delay: 45ms; }
  li:nth-child(3) { animation-delay: 90ms; }
}
@keyframes request-step { from { opacity: .7; transform: translateX(-4px); } }
</style>
