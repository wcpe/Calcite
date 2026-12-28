import { extname } from 'node:path';
import { LineCounter, parseDocument } from 'yaml';

function parseYaml(source) {
  const lineCounter = new LineCounter();
  const doc = parseDocument(source, {
    schema: 'core',
    stringKeys: true,
    resolveKnownTags: false,
    prettyErrors: false,
    lineCounter,
  });
  // 计划可能含私有地址。提示位置和错误类型，避免回显出错的原文。
  const issue = doc.errors[0] ?? doc.warnings[0];
  if (issue) {
    const { line, col } = lineCounter.linePos(issue.pos[0]);
    const detail =
      {
        DUPLICATE_KEY: '键名重复',
        MULTIPLE_DOCS: '每份文件只允许一个计划',
        TAG_RESOLVE_FAILED: '不支持的标签',
      }[issue.code] ?? issue.code;
    throw Error(`YAML 计划第 ${line} 行第 ${col} 列有误（${detail}）`);
  }
  try {
    return doc.toJS();
  } catch {
    throw Error('无法读取 YAML 计划，请检查锚点和别名引用');
  }
}

// 计划里的输入和元数据会写入 JSON，不能包含循环引用或无法保真的数字。
function checkValues(value, ancestors = new Set()) {
  if (typeof value === 'number' && !Number.isFinite(value)) throw Error('验收计划中的数字必须是有限值');
  if (!value || typeof value !== 'object') return;
  if (ancestors.has(value)) throw Error('验收计划不能包含循环引用');
  ancestors.add(value);
  for (const child of Object.values(value)) checkValues(child, ancestors);
  ancestors.delete(value);
}

/** 只在读取时区分格式，预检和录制共用后续校验。 */
export function parsePlan(file, text) {
  const source = text.replace(/^\uFEFF/, '');
  const extension = extname(file).toLowerCase();
  let plan;
  if (extension === '.yaml' || extension === '.yml') {
    plan = parseYaml(source);
  } else if (extension === '.json' || !extension) {
    try {
      plan = JSON.parse(source);
    } catch {
      throw Error('JSON 计划语法有误，请检查引号、逗号和括号');
    }
  } else {
    throw Error('请使用 .yaml、.yml 或 .json 格式的验收计划');
  }
  if (!plan || typeof plan !== 'object' || Array.isArray(plan)) throw Error('验收计划的顶层必须是对象');
  checkValues(plan);
  return plan;
}
