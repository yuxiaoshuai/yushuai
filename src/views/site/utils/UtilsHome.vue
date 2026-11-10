<template>
  <section class="utils-page">
    <div class="utils-head">
      <h1>工具箱</h1>
    </div>

    <div class="tool-grid">
      <RouterLink class="tool-card tool-card--active" to="/utils/3d-model-compressor">
        <span class="tool-content">
          <strong>3D 模型压缩</strong>
          <span>压缩 GLB / glTF 模型，优化纹理、几何数据和加载体积</span>
        </span>
      </RouterLink>

      <div
        v-for="tool in reservedTools"
        :key="tool.title"
        class="tool-card tool-card--locked"
      >
        <span class="tool-content">
          <strong>{{ tool.title }}</strong>
          <span>即将开放</span>
        </span>
      </div>
    </div>
  </section>
</template>

<script setup>
import { RouterLink } from 'vue-router'

const reservedTools = [
  { title: '图片格式转换' },
  { title: '文件压缩' },
  { title: '颜色工具' },
]
</script>

<style scoped>
.utils-page {
  position: relative;
  min-height: calc(100vh - 70px - 145px);
  color: #fff;
}

.utils-page::before {
  content: '';
  position: fixed;
  inset: 70px 0 0;
  z-index: -1;
  pointer-events: none;
  background:
    linear-gradient(135deg, rgba(64, 180, 255, 0.16), transparent 34%),
    linear-gradient(245deg, rgba(155, 107, 250, 0.14), transparent 38%),
    linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.03) 1px, transparent 1px);
  background-size: auto, auto, 36px 36px, 36px 36px;
  mask-image: linear-gradient(180deg, #000 0%, transparent 76%);
}

.utils-head {
  max-width: 760px;
  margin-bottom: 28px;
}

.utils-head h1 {
  margin: 0;
  color: var(--site-heading, #f5f7fb);
  font-size: 34px;
  line-height: 1.15;
}

.tool-grid {
  display: grid;
  grid-template-columns: repeat(4, minmax(0, 1fr));
  gap: 18px;
}

.tool-card {
  position: relative;
  /* min-height: 110px; */
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 20px;
  padding: 18px;
  overflow: hidden;
  border: 1px solid rgba(230, 237, 243, 0.13);
  border-radius: 8px;
  background:
    linear-gradient(145deg, rgba(24, 31, 49, 0.84), rgba(10, 14, 27, 0.78)),
    rgba(17, 24, 38, 0.72);
  color: inherit;
  text-decoration: none;
  backdrop-filter: blur(14px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
  transition: transform 0.2s ease, border-color 0.2s ease, filter 0.2s ease;
}

.tool-card::after {
  content: '';
  position: absolute;
  inset: auto 0 0;
  height: 2px;
  background: linear-gradient(90deg, #34d7ff, #8a78ff, #45f0a2);
  opacity: 0.55;
}

.tool-card--active:hover {
  transform: translateY(-3px);
  border-color: rgba(98, 215, 255, 0.44);
  filter: brightness(1.06);
}

.tool-card--locked {
  opacity: 0.72;
}

.tool-card--locked::after {
  opacity: 0.22;
}


.tool-content {
  display: grid;
  gap: 8px;
}

.tool-content strong {
  color: #f5f7fb;
  font-size: 17px;
  line-height: 1.25;
}

.tool-content span {
  color: rgba(230, 237, 243, 0.66);
  font-size: 13px;
  line-height: 1.55;
}

@media (max-width: 1200px) {
  .tool-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }
}

@media (max-width: 620px) {
  .utils-head h1 {
    font-size: 28px;
  }

  .tool-grid {
    grid-template-columns: 1fr;
  }
}
</style>
