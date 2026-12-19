'use strict';
/**
 * j2_evidence.js — j2_agent_loop 拆分第 9 刀 (2026-12-18)
 *
 * 主循环体 (4,400+ 行的 _runAgentLoopLegacyStream) 里, 这一族是最干净的「嵌套 helper」:
 * 3 个单行 const 箭头函数, 只依赖两个纯数据 (messages 数组 / toolsUsed 列表) +
 * 1 个模块级 _hasArtifactEvidence。闭包浅、无副作用、可独立单测。搬出后主循环按原名
 * 在调用点直接 import 这三个工厂的产物。
 *
 * 搬出的是「工厂」而不是「实例」—— 实例必须在主循环里 build (因为要绑当前轮
 * 的 messages/toolsUsed)。工厂本身是纯的, 拿到 (messages, toolsUsed, hasArtifactEvidence)
 * 就返回 3 个绑定好的 helper, 零行为变化。
 */

/**
 * 主循环每轮 build 一次:
 *   const { _evidenceText, _hasWriteProof, _artifactAligned } = createEvidenceHelpers(messages, toolsUsed, _hasArtifactEvidence);
 * 返回 3 个 helper (签名与原嵌套 const 完全一致)。
 */
function create(messages, toolsUsed, hasArtifactEvidence) {
  const _evidenceText = () => messages.map(m => typeof m?.content === 'string' ? m.content : JSON.stringify(m?.content || '')).join('\n');
  const _hasWriteProof = () => toolsUsed.includes('write_file') || toolsUsed.includes('file_edit') || toolsUsed.includes('apply_patch');
  const _artifactAligned = (text) => _hasWriteProof() && hasArtifactEvidence(text, _evidenceText());
  return { _evidenceText, _hasWriteProof, _artifactAligned };
}

module.exports = { create };
