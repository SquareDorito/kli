import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KLI_ROOT = path.resolve(__dirname, '..');

function resolveToneDir() {
  if (process.env.TONE_DIR) return path.resolve(process.env.TONE_DIR);
  return path.resolve(KLI_ROOT, '..', 'tone');
}

function resolveGlobalToneDir() {
  return process.env.TONE_GLOBAL_DIR || path.join(os.homedir(), '.tone');
}

async function loadToneModules() {
  const toneDir = resolveToneDir();
  const presetsPath = path.join(toneDir, 'lib', 'presets.js');
  const generatorPath = path.join(toneDir, 'lib', 'generator.js');
  const customStorePath = path.join(toneDir, 'lib', 'customStore.js');

  if (!fs.existsSync(presetsPath) || !fs.existsSync(generatorPath)) {
    throw new Error(`Tone installation not found at ${toneDir}`);
  }

  const [presets, generator, customStore] = await Promise.all([
    import(pathToFileURL(presetsPath).href),
    import(pathToFileURL(generatorPath).href),
    fs.existsSync(customStorePath)
      ? import(pathToFileURL(customStorePath).href)
      : Promise.resolve(null),
  ]);
  return { toneDir, presets, generator, customStore };
}

function readJsonSafe(filePath) {
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf-8'));
  } catch {
    return null;
  }
}

async function findToneServerUrl({ kliRequest, ensureServer = false, projectName = null }) {
  try {
    const devData = await kliRequest('GET', '/api/dev-servers');
    const projects = devData.projects || [];
    const toneProj = projects.find(
      (p) =>
        p.rawName === 'tone' ||
        p.projectName?.toLowerCase() === 'tone' ||
        path.resolve(p.projectPath || '') === resolveToneDir()
    );

    let baseUrl = toneProj?.runningServers?.[0]?.url || null;
    let started = false;

    if (!baseUrl && ensureServer && toneProj?.projectId) {
      const startedRes = await kliRequest(
        'POST',
        `/api/dev-servers/${encodeURIComponent(toneProj.projectId)}/start`,
        {}
      );
      baseUrl = startedRes?.url || (startedRes?.port ? `http://localhost:${startedRes.port}` : null);
      started = Boolean(baseUrl);
    }

    const pickerUrl = baseUrl
      ? projectName
        ? `${baseUrl}/?project=${encodeURIComponent(projectName)}`
        : baseUrl
      : null;

    return {
      toneRunning: Boolean(baseUrl),
      toneStarted: started,
      toneProjectId: toneProj?.projectId || null,
      toneBaseUrl: baseUrl,
      pickerUrl,
    };
  } catch {
    return {
      toneRunning: false,
      toneStarted: false,
      toneProjectId: null,
      toneBaseUrl: null,
      pickerUrl: null,
    };
  }
}

async function resolveTargetProject({ projectId, projectPath, kliRequest }) {
  if (projectPath) {
    const abs = path.resolve(projectPath);
    return { projectName: path.basename(abs), projectPath: abs, projectId: projectId || null };
  }
  if (projectId) {
    const data = await kliRequest('GET', '/api/projects');
    const match = (data.projects || []).find(
      (p) => p.id === projectId || p.name === projectId || p.rawName === projectId
    );
    if (!match?.path) {
      throw new Error(`KLI project "${projectId}" not found`);
    }
    return {
      projectName: path.basename(match.path),
      projectPath: match.path,
      projectId: match.id,
    };
  }
  return null;
}

export async function getToneStatus({
  projectId = null,
  projectPath = null,
  ensureServer = false,
  kliRequest,
}) {
  const { presets, customStore } = await loadToneModules();
  const globalDir = resolveGlobalToneDir();
  const globalDefaultDoc = readJsonSafe(path.join(globalDir, 'default-design.json'));
  const customPresets = customStore ? customStore.loadCustomPresets(globalDir) : null;

  const target = await resolveTargetProject({ projectId, projectPath, kliRequest });
  let projectStatus = null;

  if (target) {
    const designMdPath = path.join(target.projectPath, 'DESIGN.md');
    const tokensCssPath = path.join(target.projectPath, 'design', 'tokens.css');
    const toneJsonPath = path.join(target.projectPath, 'design', 'tone.json');
    const toneDoc = readJsonSafe(toneJsonPath);
    projectStatus = {
      projectId: target.projectId,
      projectName: target.projectName,
      projectPath: target.projectPath,
      hasDesignMd: fs.existsSync(designMdPath),
      hasTokensCss: fs.existsSync(tokensCssPath),
      hasToneJson: Boolean(toneDoc),
      currentConfig: toneDoc?.config || null,
      updatedAt: toneDoc?.updatedAt || null,
    };
  }

  const serverInfo = await findToneServerUrl({
    kliRequest,
    ensureServer,
    projectName: target?.projectName || null,
  });

  const allArchetypes = [
    ...presets.ARCHETYPES,
    ...(customPresets?.archetypes || []),
  ].map((a) => ({
    id: a.id,
    name: a.name,
    tagline: a.tagline,
    defaultColorMode: a.defaults?.colorMode || 'light',
    custom: Boolean(a.custom),
  }));

  return {
    ok: true,
    project: projectStatus,
    hasGlobalDefault: Boolean(globalDefaultDoc?.config),
    globalDefaultConfig: globalDefaultDoc?.config || null,
    archetypes: allArchetypes,
    ...serverInfo,
  };
}

export async function applyToneDesign({
  projectId = null,
  projectPath = null,
  archetype = null,
  colorMode = null,
  config = null,
  useGlobalDefault = false,
  kliRequest,
}) {
  const target = await resolveTargetProject({ projectId, projectPath, kliRequest });
  if (!target) {
    throw new Error('Either projectId or projectPath is required');
  }
  if (!fs.existsSync(target.projectPath)) {
    throw new Error(`Project directory does not exist: ${target.projectPath}`);
  }

  const { presets, generator, customStore } = await loadToneModules();
  const globalDir = resolveGlobalToneDir();
  const globalDefaultDoc = readJsonSafe(path.join(globalDir, 'default-design.json'));
  const savedCustom = customStore ? customStore.loadCustomPresets(globalDir) : null;
  const existingProjectDoc = readJsonSafe(path.join(target.projectPath, 'design', 'tone.json'));

  const mergedCustom = customStore
    ? customStore.mergeCustomPresets(
        savedCustom,
        globalDefaultDoc?.customPresets,
        existingProjectDoc?.customPresets
      )
    : savedCustom;

  let nextConfig = {};
  if (useGlobalDefault || (!archetype && !config)) {
    nextConfig = { ...(globalDefaultDoc?.config || presets.defaultConfig()) };
  }
  if (archetype) {
    const allArchetypes = [...presets.ARCHETYPES, ...(mergedCustom?.archetypes || [])];
    const found = allArchetypes.find((a) => a.id === archetype);
    if (!found) {
      throw new Error(
        `Unknown Tone archetype "${archetype}". Available: ${allArchetypes.map((a) => a.id).join(', ')}`
      );
    }
    nextConfig = { archetype: found.id, ...found.defaults };
  }
  if (config && typeof config === 'object') {
    nextConfig = { ...nextConfig, ...config };
  }
  if (colorMode === 'light' || colorMode === 'dark') {
    nextConfig.colorMode = colorMode;
  }

  const bundle = generator.generateBundle(nextConfig, target.projectName, mergedCustom);
  const written = [];
  for (const [relPath, content] of Object.entries(bundle)) {
    const abs = path.join(target.projectPath, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf-8');
    written.push(abs);
  }

  const serverInfo = await findToneServerUrl({
    kliRequest,
    ensureServer: false,
    projectName: target.projectName,
  });

  const resolved = presets.resolveTokens(nextConfig, mergedCustom);

  return {
    ok: true,
    projectId: target.projectId,
    projectName: target.projectName,
    projectPath: target.projectPath,
    appliedConfig: resolved.config,
    written,
    pickerUrl: serverInfo.pickerUrl,
  };
}
