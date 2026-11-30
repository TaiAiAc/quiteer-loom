<script setup lang="ts">
import { withBase } from 'vitepress';

const guides = [
  { title: '连接本地项目', detail: '选择安装包，打开桌面工作台并连接项目目录。', path: '/guide/getting-started' },
  { title: '接入你的 Agent', detail: '为 Codex、Claude Code、Cursor 或 Antigravity 配置 Hook 和 MCP。', path: '/guide/ai-agents' },
  { title: '查 CLI 与 MCP 命令', detail: '查看诊断、构建、开发服务、文件锁和 Git 快照的调用方式。', path: '/reference/capabilities' },
];
</script>

<template>
  <div class="loom-home">
    <section class="home-intro" aria-labelledby="home-title">
      <div class="home-copy">
        <h1 id="home-title"><span translate="no">Quiteer Loom</span><br>本地 AI 开发工作台</h1>
        <p>在桌面整理项目资料和待办。让 Agent 在自己的工具里读取同一个工作区，检查代码、运行构建和开发服务。</p>
        <div class="home-actions">
          <a class="home-install" href="https://github.com/TaiAiAc/quiteer-loom/releases">下载桌面端 <span aria-hidden="true">↗</span></a>
          <a :href="withBase('/guide/ai-agents.html')">接入 AI 工具 <span aria-hidden="true">→</span></a>
        </div>
      </div>
      <figure class="directory-figure">
        <figcaption>工作区目录示意</figcaption>
        <div class="directory-block">
          <h2>宿主项目</h2>
          <code translate="no">project/</code>
          <ul><li><code>src/</code><span>业务源码</span></li><li><code>package.json</code><span>项目依赖</span></li></ul>
        </div>
        <div class="directory-block shadow-directory">
          <h2>影子工作区</h2>
          <code translate="no">~/.cache/shadow-toolchain/<wbr>&lt;hash&gt;/</code>
          <ul><li><code>todos.json</code><span>本项目待办</span></li><li><code>assets-pool/</code><span>附件缓存</span></li></ul>
        </div>
      </figure>
    </section>
    <section class="home-guides" aria-labelledby="guide-title">
      <h2 id="guide-title">使用指南</h2>
      <div class="guide-grid">
        <a v-for="guide in guides" :key="guide.path" :href="withBase(guide.path + '.html')">
          <h3>{{ guide.title }} <span aria-hidden="true">↗</span></h3>
          <p>{{ guide.detail }}</p>
        </a>
      </div>
    </section>
    <nav class="home-more" aria-label="深入了解">
      <a :href="withBase('/guide/getting-started.html#install-cli')">安装命令行</a>
      <a :href="withBase('/guide/architecture.html')">影子工作区原理</a>
      <a :href="withBase('/guide/harness-workflow.html')">Harness 工作流</a>
      <a :href="withBase('/guide/modules.html')">桌面模块与待办</a>
      <a :href="withBase('/guide/state-machines.html')">状态流转</a>
    </nav>
  </div>
</template>
