<script setup>
import { NodeViewContent, NodeViewWrapper, nodeViewProps } from '@tiptap/vue-3'
import { ElButton, ElTooltip } from 'element-plus'
defineProps(nodeViewProps)
</script>

<template>
  <NodeViewWrapper class="blog-media-text" :data-side="node.attrs.side">
    <div class="blog-layout-actions" contenteditable="false">
      <ElTooltip content="切换图片位置">
        <ElButton size="small" @click="updateAttributes({ side: node.attrs.side === 'left' ? 'right' : 'left' })">
          {{ node.attrs.side === 'left' ? '左图右文' : '右图左文' }}
        </ElButton>
      </ElTooltip>
      <ElButton size="small" @click="deleteNode">删除图文块</ElButton>
    </div>
    <NodeViewContent class="blog-media-text__content" />
  </NodeViewWrapper>
</template>
