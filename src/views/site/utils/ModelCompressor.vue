<template>
  <section class="compressor-page">
    <nav class="breadcrumb" aria-label="Breadcrumb">
      <RouterLink to="/utils">工具箱</RouterLink>
      <span>|</span>
      <span>3D 模型压缩</span>
    </nav>

    <div class="compressor-head">
      <h1>3D 模型压缩</h1>
    </div>

    <div class="compressor-layout">
      <section class="compressor-panel upload-panel">
        <h2>上传模型</h2>
        <label
          class="drop-zone"
          :class="{ 'is-dragging': isDragging, 'has-file': selectedFile }"
          @dragover.prevent="isDragging = true"
          @dragleave.prevent="isDragging = false"
          @drop.prevent="handleDrop"
        >
          <input
            ref="fileInput"
            type="file"
            accept=".glb,.gltf,model/gltf-binary,model/gltf+json"
            @change="handleFileSelect"
          />
          <span class="drop-icon">
            <i class="fa-solid fa-cloud-arrow-up" aria-hidden="true"></i>
          </span>
          <strong>{{ selectedFile ? '已选择模型' : '拖拽或点击选择文件' }}</strong>
          <span>优先支持 .glb；.gltf 需注意外部 .bin 与贴图依赖</span>
        </label>

        <div v-if="selectedFile" class="file-info">
          <div>
            <span>文件名</span>
            <strong>{{ selectedFile.name }}</strong>
          </div>
          <div>
            <span>文件大小</span>
            <strong>{{ formatBytes(selectedFile.size) }}</strong>
          </div>
          <div>
            <span>文件类型</span>
            <strong>{{ selectedFile.type || fileExtension }}</strong>
          </div>
        </div>

        <div class="result-panel">
          <div class="result-head">
            <h2>结果</h2>
            <span v-if="statusText" class="status-pill">{{ statusText }}</span>
          </div>

          <div class="result-grid">
            <div class="result-item">
              <span>原始大小</span>
              <strong>{{ result ? formatBytes(result.originalSize) : '-' }}</strong>
            </div>
            <div class="result-item">
              <span>压缩后大小</span>
              <strong>{{ result ? formatBytes(result.compressedSize) : '-' }}</strong>
            </div>
            <div class="result-item">
              <span>压缩率</span>
              <strong>{{ result ? `${result.ratio}%` : '-' }}</strong>
            </div>
          </div>

          <p v-if="loaderTip" class="loader-tip">{{ loaderTip }}</p>
          <p v-if="errorMessage" class="error-message">{{ errorMessage }}</p>
        </div>
      </section>

      <section class="compressor-panel config-panel">
        <h2>压缩配置</h2>

        <div class="config-stack">
          <div class="config-section">
            <div class="config-section-head">压缩算法</div>
            <div class="field">
              <el-select
                v-model="form.algorithm"
                class="config-select"
                popper-class="compressor-select-popper"
                size="large"
              >
                <el-option label="不压缩" value="none" />
                <el-option label="meshopt" value="meshopt" />
                <el-option label="Draco" value="draco" />
              </el-select>
              <p v-if="form.algorithm === 'draco'" class="algorithm-warning">
                ⚠️ 使用 Draco 压缩后，加载模型时需要在 GLTF Loader 中配置 DRACOLoader。
              </p>
            </div>
          </div>

          <div class="config-section">
            <div class="config-section-head">最大纹理尺寸</div>
            <div class="field">
              <el-select
                v-model="form.maxTextureSize"
                class="config-select"
                popper-class="compressor-select-popper"
                size="large"
              >
                <el-option label="不限制" value="" />
                <el-option label="512 x 512" value="512" />
                <el-option label="1024 x 1024" value="1024">
                  <div class="texture-option">
                    <span>1024 x 1024</span>
                    <span class="texture-option-tag">推荐</span>
                  </div>
                </el-option>
                <el-option label="2048 x 2048" value="2048" />
                <el-option label="4096 x 4096" value="4096" />
              </el-select>
            </div>
          </div>

          <div class="config-section">
            <div class="config-section-head">基础优化</div>
            <div class="option-grid" aria-label="优化选项">
              <div v-for="option in basicOptimizationOptions" :key="option.key" class="check-option">
                <el-checkbox v-model="form[option.key]" class="config-checkbox">
                  {{ option.label }}
                </el-checkbox>
              </div>
            </div>
          </div>

          <div class="option-divider"></div>

          <div class="config-section simplify-block">
            <div class="config-section-head">几何简化</div>
            <div class="check-option simplify-toggle">
              <el-checkbox v-model="form.simplify" class="config-checkbox">
                简化几何体
              </el-checkbox>
            </div>

            <div class="slider-field" :class="{ 'is-disabled': !form.simplify }">
              <div class="slider-label-row">
                <span>简化比例</span>
                <el-slider
                  v-model="form.simplifyRatio"
                  class="config-slider"
                  :disabled="!form.simplify"
                  :min="10"
                  :max="100"
                  :step="5"
                  :format-tooltip="formatSimplifyTooltip"
                />
                <strong>{{ form.simplifyRatio }}%</strong>
              </div>
            </div>
          </div>
        </div>

        <div class="action-row">
          <button class="btn primary" :disabled="!canSubmit" @click="compress">
            <i
              class="fa-solid"
              :class="isCompressing ? 'fa-spinner fa-spin' : 'fa-bolt'"
              aria-hidden="true"
            ></i>
            {{ isCompressing ? '压缩中' : '开始压缩' }}
          </button>
          <button class="btn" :disabled="isCompressing" @click="clearAll">
            <i class="fa-solid fa-rotate-left" aria-hidden="true"></i>
            清空
          </button>
          <a
            v-if="result?.downloadUrl"
            class="btn download"
            :href="result.downloadUrl"
            :download="result.fileName"
          >
            <i class="fa-solid fa-download" aria-hidden="true"></i>
            下载压缩后模型
          </a>
        </div>
      </section>
    </div>
  </section>
</template>

<script setup>
import { computed, reactive, ref } from 'vue'
import { RouterLink } from 'vue-router'
import { ElCheckbox, ElOption, ElSelect, ElSlider } from 'element-plus'
import 'element-plus/es/components/select/style/css'
import 'element-plus/es/components/checkbox/style/css'
import 'element-plus/es/components/slider/style/css'

const selectedFile = ref(null)
const fileInput = ref(null)
const isDragging = ref(false)
const isCompressing = ref(false)
const result = ref(null)
const errorMessage = ref('')

const form = reactive({
  algorithm: 'meshopt',
  maxTextureSize: '1024',
  dedup: true,
  prune: true,
  weld: true,
  flatten: true,
  join: true,
  instance: false,
  simplify: false,
  simplifyRatio: 75,
})

const basicOptimizationOptions = [
  { key: 'dedup', label: '移除重复数据' },
  { key: 'prune', label: '移除未使用的数据' },
  { key: 'weld', label: '合并顶点' },
  { key: 'flatten', label: '展开节点层级' },
  { key: 'join', label: '合并网格' },
  { key: 'instance', label: '实例化重复网格' },
]

const canSubmit = computed(() => Boolean(selectedFile.value) && !isCompressing.value)

const fileExtension = computed(() => {
  if (!selectedFile.value?.name) return '-'
  const parts = selectedFile.value.name.split('.')
  return parts.length > 1 ? `.${parts.at(-1).toLowerCase()}` : '-'
})

const statusText = computed(() => {
  if (isCompressing.value) return '处理中'
  if (result.value) return '已完成'
  if (errorMessage.value) return '失败'
  return ''
})

const loaderTip = computed(() => {
  if (!result.value) return ''
  if (result.value.algorithm === 'draco') {
    return 'Draco 压缩后的 GLB 在 Three.js 中需要配置 DRACOLoader。'
  }
  if (result.value.algorithm === 'meshopt') {
    return 'meshopt 压缩后的 GLB 在 Three.js 中需要配置 MeshoptDecoder。'
  }
  return ''
})

function handleFileSelect(event) {
  const [file] = event.target.files || []
  setFile(file)
}

function handleDrop(event) {
  isDragging.value = false
  const [file] = event.dataTransfer.files || []
  setFile(file)
}

function setFile(file) {
  result.value = null
  errorMessage.value = ''

  if (!file) return

  const ext = `.${file.name.split('.').at(-1)?.toLowerCase() || ''}`
  if (!['.glb', '.gltf'].includes(ext)) {
    selectedFile.value = null
    if (fileInput.value) fileInput.value.value = ''
    errorMessage.value = '请选择 .glb 或 .gltf 模型文件。'
    return
  }

  selectedFile.value = file
}

async function compress() {
  if (!selectedFile.value || isCompressing.value) return

  isCompressing.value = true
  result.value = null
  errorMessage.value = ''

  const formData = new FormData()
  formData.append('file', selectedFile.value)
  formData.append('algorithm', form.algorithm)
  formData.append('maxTextureSize', form.maxTextureSize)

  basicOptimizationOptions.forEach((option) => {
    formData.append(option.key, String(Boolean(form[option.key])))
  })
  formData.append('simplify', String(Boolean(form.simplify)))
  formData.append('simplifyRatio', String(form.simplifyRatio))

  try {
    const response = await fetch('/api/model-compressor/compress', {
      method: 'POST',
      body: formData,
    })

    const payload = await parseResponse(response)

    if (!response.ok || !payload?.success) {
      throw new Error(payload?.error || payload?.message || '模型压缩失败。')
    }

    result.value = payload
  } catch (error) {
    errorMessage.value = error?.message || '模型压缩失败，请稍后重试。'
  } finally {
    isCompressing.value = false
  }
}

async function parseResponse(response) {
  const text = await response.text()
  if (!text) return null

  try {
    return JSON.parse(text)
  } catch {
    return { message: text }
  }
}

function clearAll() {
  if (isCompressing.value) return
  selectedFile.value = null
  result.value = null
  errorMessage.value = ''
  if (fileInput.value) fileInput.value.value = ''
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KB', 'MB', 'GB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  const value = bytes / 1024 ** index
  return `${value.toFixed(value >= 10 || index === 0 ? 0 : 1)} ${units[index]}`
}

function formatDuration(ms) {
  if (!Number.isFinite(ms)) return '-'
  if (ms < 1000) return `${ms} ms`
  return `${(ms / 1000).toFixed(1)} s`
}

function formatSimplifyTooltip(value) {
  return `保留 ${value}%`
}

function algorithmLabel(value) {
  const labels = {
    none: '不压缩',
    meshopt: 'meshopt',
    draco: 'Draco',
  }
  return labels[value] || value
}
</script>

<style scoped>
.compressor-page {
  position: relative;
  min-height: calc(100vh - 70px - 145px);
  color: #fff;
}

.compressor-page::before {
  content: '';
  position: fixed;
  inset: 70px 0 0;
  z-index: -1;
  pointer-events: none;
  background:
    linear-gradient(120deg, rgba(64, 180, 255, 0.16), transparent 34%),
    linear-gradient(250deg, rgba(155, 107, 250, 0.14), transparent 42%),
    linear-gradient(rgba(255, 255, 255, 0.035) 1px, transparent 1px),
    linear-gradient(90deg, rgba(255, 255, 255, 0.03) 1px, transparent 1px);
  background-size: auto, auto, 36px 36px, 36px 36px;
  mask-image: linear-gradient(180deg, #000 0%, transparent 78%);
}

.breadcrumb {
  display: inline-flex;
  align-items: center;
  gap: 10px;
  min-height: 32px;
  margin-bottom: 14px;
  padding: 0 10px;
  border: 1px solid rgba(125, 232, 255, 0.16);
  border-radius: 8px;
  background: var(--site-breadcrumb-background, rgba(8, 12, 24, 0.48));
  color: var(--site-breadcrumb-text, rgba(230, 237, 243, 0.62));
  font-size: 13px;
  backdrop-filter: blur(12px);
}

.breadcrumb a {
  color: var(--site-breadcrumb-link, rgba(125, 232, 255, 0.9));
  text-decoration: none;
}

.breadcrumb a:hover {
  color: var(--site-breadcrumb-hover, #b9f6ff);
}

.compressor-head {
  margin-bottom: 20px;
}

.compressor-head h1 {
  margin: 0;
  color: var(--site-heading, #f5f7fb);
  font-size: 34px;
  line-height: 1.15;
}

.compressor-layout {
  display: grid;
  grid-template-columns: minmax(0, 0.88fr) minmax(0, 1.12fr);
  gap: 18px;
  align-items: stretch;
}

.compressor-panel {
  border: 1px solid rgba(230, 237, 243, 0.13);
  border-radius: 8px;
  background:
    linear-gradient(145deg, rgba(24, 31, 49, 0.84), rgba(10, 14, 27, 0.78)),
    rgba(17, 24, 38, 0.72);
  backdrop-filter: blur(14px);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.06);
}

.compressor-panel h2 {
  margin: 0 0 16px;
  color: #f5f7fb;
  font-size: 18px;
  line-height: 1.3;
}

.upload-panel,
.config-panel {
  padding: 18px;
}

.drop-zone {
  min-height: 236px;
  display: flex;
  flex-direction: column;
  align-items: center;
  justify-content: center;
  gap: 10px;
  padding: 22px;
  border: 1px dashed rgba(125, 232, 255, 0.36);
  border-radius: 8px;
  background:
    linear-gradient(135deg, rgba(64, 180, 255, 0.12), transparent 50%),
    rgba(8, 12, 24, 0.46);
  color: rgba(230, 237, 243, 0.7);
  text-align: center;
  cursor: pointer;
  transition: transform 0.2s ease, border-color 0.2s ease, background 0.2s ease;
}

.drop-zone input {
  display: none;
}

.drop-zone:hover,
.drop-zone.is-dragging {
  transform: translateY(-2px);
  border-color: rgba(125, 232, 255, 0.78);
  background:
    linear-gradient(135deg, rgba(64, 180, 255, 0.18), transparent 52%),
    rgba(8, 12, 24, 0.56);
}

.drop-zone.has-file {
  border-color: rgba(69, 240, 162, 0.44);
}

.drop-icon {
  width: 50px;
  height: 50px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  border: 1px solid rgba(98, 215, 255, 0.28);
  border-radius: 8px;
  background: rgba(64, 180, 255, 0.12);
  color: #7de8ff;
  font-size: 22px;
}

.drop-zone strong {
  color: #f5f7fb;
  font-size: 16px;
}

.drop-zone span:last-child {
  max-width: 360px;
  font-size: 13px;
  line-height: 1.5;
}

.file-info {
  display: grid;
  gap: 10px;
  margin-top: 14px;
}

.file-info div,
.result-item {
  min-width: 0;
  padding: 12px;
  border: 1px solid rgba(230, 237, 243, 0.1);
  border-radius: 8px;
  background: rgba(5, 9, 18, 0.42);
}

.file-info span,
.result-item span,
.field span {
  display: block;
  margin-bottom: 6px;
  color: rgba(230, 237, 243, 0.52);
  font-size: 12px;
}

.file-info strong,
.result-item strong {
  display: block;
  overflow-wrap: anywhere;
  color: #f5f7fb;
  font-size: 14px;
  line-height: 1.45;
}

.config-stack {
  display: grid;
  gap: 14px;
}

.config-section {
  padding: 14px;
  border: 1px solid rgba(230, 237, 243, 0.1);
  border-radius: 8px;
  background: rgba(5, 9, 18, 0.3);
}

.config-section-head {
  margin-bottom: 10px;
  color: rgba(230, 237, 243, 0.78);
  font-size: 13px;
  font-weight: 800;
  line-height: 1.3;
}

.config-select {
  width: 100%;
}

.algorithm-warning {
  margin: 7px 0 0;
  color: rgba(255, 226, 174, 0.96);
  font-size: 13px;
  line-height: 1.5;
}

:deep(.config-select .el-select__wrapper) {
  min-height: 42px;
  border: 1px solid rgba(230, 237, 243, 0.13);
  border-radius: 8px;
  background: rgba(13, 20, 36, 0.96);
  box-shadow: none;
}

:deep(.config-select .el-select__wrapper.is-focused),
:deep(.config-select .el-select__wrapper:hover) {
  border-color: rgba(125, 232, 255, 0.62);
  box-shadow: 0 0 0 3px rgba(64, 180, 255, 0.14);
}

:deep(.config-select .el-select__selected-item),
:deep(.config-select .el-select__placeholder),
:deep(.config-select .el-select__caret) {
  color: #f5f7fb;
}

.option-grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 10px;
}

.option-divider {
  height: 1px;
  margin: 2px 0;
  background: linear-gradient(90deg, transparent, rgba(125, 232, 255, 0.26), transparent);
}

.check-option {
  min-height: 42px;
  display: flex;
  align-items: center;
  padding: 10px 12px;
  border: 1px solid rgba(230, 237, 243, 0.1);
  border-radius: 8px;
  background: rgba(5, 9, 18, 0.38);
  color: rgba(230, 237, 243, 0.76);
  font-size: 13px;
  cursor: pointer;
}

.simplify-block {
  display: grid;
  gap: 12px;
}

.simplify-toggle {
  max-width: 320px;
}

.slider-field {
  padding: 12px 16px;
  border: 1px solid rgba(125, 232, 255, 0.16);
  border-radius: 8px;
  background:
    linear-gradient(135deg, rgba(64, 180, 255, 0.08), transparent 55%),
    rgba(5, 9, 18, 0.38);
  transition: opacity 0.2s ease, border-color 0.2s ease;
}

.slider-field.is-disabled {
  opacity: 0.58;
  border-color: rgba(230, 237, 243, 0.1);
}

.slider-label-row {
  display: flex;
  align-items: center;
  gap: 14px;
}

.slider-label-row span {
  flex: 0 0 auto;
  color: rgba(230, 237, 243, 0.58);
  font-size: 12px;
  white-space: nowrap;
}

.slider-label-row strong {
  flex: 0 0 42px;
  color: #7de8ff;
  font-size: 13px;
  text-align: right;
  white-space: nowrap;
}

.config-checkbox {
  width: 100%;
  height: auto;
  margin: 0;
  --el-checkbox-checked-bg-color: #40b4ff;
  --el-checkbox-checked-input-border-color: #40b4ff;
  --el-checkbox-input-border-color-hover: #7de8ff;
}

:deep(.config-checkbox .el-checkbox__input) {
  line-height: 1;
}

:deep(.config-checkbox .el-checkbox__inner) {
  width: 16px;
  height: 16px;
  border-color: rgba(125, 232, 255, 0.42);
  background: rgba(5, 9, 18, 0.7);
}

:deep(.config-checkbox .el-checkbox__label) {
  color: rgba(230, 237, 243, 0.82);
  font-size: 13px;
  line-height: 1.35;
}

:deep(.config-slider) {
  flex: 1 1 auto;
  min-width: 80px;
  --el-slider-main-bg-color: #40b4ff;
  --el-slider-runway-bg-color: #172033;
  --el-slider-stop-bg-color: rgba(230, 237, 243, 0.28);
  --el-slider-button-wrapper-size: 30px;
  --el-slider-button-wrapper-offset: -12px;
  --el-slider-button-size: 14px;
  padding: 0 2px;
}

:deep(.config-slider .el-slider__runway) {
  height: 6px;
}

:deep(.config-slider .el-slider__bar) {
  height: 6px;
  background: #40b4ff;
}

:deep(.config-slider .el-slider__button) {
  border-color: #7de8ff;
  background: #dffaff;
  box-shadow: 0 0 14px rgba(64, 180, 255, 0.44);
}

:global(.compressor-select-popper.el-popper) {
  border-color: rgba(125, 232, 255, 0.18);
  background: #0d1424;
}

:global(.compressor-select-popper .el-select-dropdown) {
  background: #0d1424;
}

:global(.compressor-select-popper .el-select-dropdown__item) {
  color: rgba(230, 237, 243, 0.78);
}

:global(.compressor-select-popper .el-select-dropdown__item.is-hovering),
:global(.compressor-select-popper .el-select-dropdown__item:hover) {
  background: rgba(64, 180, 255, 0.12);
}

:global(.compressor-select-popper .el-select-dropdown__item.is-selected) {
  color: #7de8ff;
}

:global(.compressor-select-popper .texture-option) {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
}

:global(.compressor-select-popper .texture-option-tag) {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  min-height: 20px;
  padding: 0 7px;
  border: 1px solid rgba(69, 240, 162, 0.26);
  border-radius: 6px;
  background: rgba(69, 240, 162, 0.12);
  color: #a4ffd5;
  font-size: 12px;
  font-weight: 800;
  line-height: 1;
}

:global(.compressor-select-popper .el-popper__arrow::before) {
  border-color: rgba(125, 232, 255, 0.18);
  background: #0d1424;
}

.action-row {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  margin-top: 18px;
}

.btn {
  min-height: 40px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 8px;
  padding: 0 14px;
  border: 1px solid rgba(230, 237, 243, 0.13);
  border-radius: 8px;
  background: rgba(15, 22, 35, 0.82);
  color: #f5f7fb;
  font-size: 13px;
  font-weight: 800;
  text-decoration: none;
  cursor: pointer;
  transition: transform 0.16s ease, border-color 0.2s ease, filter 0.2s ease;
}

.btn:hover:not(:disabled) {
  transform: translateY(-1px);
  border-color: rgba(125, 232, 255, 0.46);
  filter: brightness(1.08);
}

.btn:disabled {
  opacity: 0.52;
  cursor: not-allowed;
}

.btn.primary {
  background: linear-gradient(135deg, rgba(64, 180, 255, 0.38), rgba(138, 120, 255, 0.28));
  border-color: rgba(125, 232, 255, 0.36);
}

.btn.download {
  border-color: rgba(69, 240, 162, 0.36);
  background: rgba(69, 240, 162, 0.12);
  color: #a4ffd5;
}

.result-panel {
  margin-top: 18px;
  padding-top: 18px;
  border-top: 1px solid rgba(230, 237, 243, 0.1);
}

.result-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}

.result-head h2 {
  margin: 0;
}

.status-pill {
  padding: 4px 8px;
  border: 1px solid rgba(125, 232, 255, 0.28);
  border-radius: 6px;
  color: rgba(125, 232, 255, 0.9);
  font-size: 12px;
  font-weight: 800;
}

.result-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.loader-tip,
.error-message {
  margin: 14px 0 0;
  padding: 11px 12px;
  border-radius: 8px;
  font-size: 13px;
  line-height: 1.5;
}

.loader-tip {
  border: 1px solid rgba(98, 215, 255, 0.18);
  background: rgba(64, 180, 255, 0.08);
  color: rgba(190, 243, 255, 0.9);
}

.error-message {
  border: 1px solid rgba(255, 107, 107, 0.24);
  background: rgba(255, 107, 107, 0.1);
  color: rgba(255, 188, 188, 0.95);
}

@media (max-width: 1100px) {
  .compressor-layout,
  .result-grid {
    grid-template-columns: repeat(2, minmax(0, 1fr));
  }

  .result-item--wide {
    grid-column: span 2;
  }
}

@media (max-width: 680px) {
  .compressor-head h1 {
    font-size: 28px;
  }

  .compressor-layout,
  .option-grid,
  .result-grid {
    grid-template-columns: 1fr;
  }

  .drop-zone {
    min-height: 210px;
  }

  .result-item--wide {
    grid-column: auto;
  }

  .action-row .btn,
  .action-row a {
    width: 100%;
  }
}
</style>
