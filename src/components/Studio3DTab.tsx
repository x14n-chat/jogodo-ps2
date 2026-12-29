import {
  useEffect,
  useRef,
  useState,
  type ChangeEvent,
  type DragEvent,
} from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { OBJExporter } from 'three/examples/jsm/exporters/OBJExporter.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MTLLoader } from 'three/examples/jsm/loaders/MTLLoader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import {
  BookOpen,
  Box,
  Camera,
  ChevronDown,
  ChevronUp,
  Copy,
  Download,
  Eye,
  EyeOff,
  Image as ImageIcon,
  Maximize2,
  Move,
  Palette,
  Pause,
  Play,
  Plus,
  RotateCcw,
  RotateCw,
  Sun,
  Trash2,
  Upload,
} from 'lucide-react';
import { buildThreeGroupFromBudokai, parseBudokaiAsset } from '../utils/budokai.ts';

type ColorMode = 'colored' | 'textured' | 'clay';
type GizmoMode = 'translate' | 'rotate' | 'scale';

type DockTab = 'general' | 'parts' | 'transform' | 'animation' | 'guide';
type LightingPreset = 'studio' | 'day' | 'contrast';
type CameraPreset = 'front' | 'side' | 'back' | 'top' | 'iso';

interface PartItem {
  id: string;
  name: string;
  tris: number;
  visible: boolean;
}

interface PartTransform {
  px: number;
  py: number;
  pz: number;
  rx: number;
  ry: number;
  rz: number;
  scale: number;
  color: string;
  wireframe: boolean;
  visible: boolean;
  hasCustomTexture: boolean;
}

interface OriginalTransform {
  pos: THREE.Vector3;
  rot: THREE.Euler;
  scale: THREE.Vector3;
}

interface OriginalMaterialState {
  color: THREE.Color | null;
  map: THREE.Texture | null;
  wireframe: boolean;
}

// Reusable module-scope math helpers (zero GC inside animation tick)
const _camGoalPos = new THREE.Vector3();
const _camGoalTarget = new THREE.Vector3();
const _box = new THREE.Box3();
const _size = new THREE.Vector3();
const _center = new THREE.Vector3();
const _ndc = new THREE.Vector2();

function detectSoftwareWebGL(): boolean {
  const gl = document.createElement('canvas').getContext('webgl2');
  if (!gl) return true;
  const ext = gl.getExtension('WEBGL_debug_renderer_info');
  const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
  const gpu = String(gl.getParameter(param));
  gl.getExtension('WEBGL_lose_context')?.loseContext();
  return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 30000);
}

function eachMaterial(obj: THREE.Object3D, fn: (mat: THREE.Material) => void) {
  const mesh = obj as THREE.Mesh;
  if (!mesh.isMesh) return;
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  for (const m of mats) {
    if (m) fn(m);
  }
}

function getMeshTris(mesh: THREE.Mesh): number {
  const g = mesh.geometry;
  if (!g) return 0;
  return Math.round(g.index ? g.index.count / 3 : (g.attributes.position?.count ?? 0) / 3);
}

function disposeObjectTree(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (!(obj as THREE.Mesh).isMesh) return;
    const mesh = obj as THREE.Mesh;
    mesh.geometry?.dispose();
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    for (const m of mats) {
      if (!m) continue;
      const matRecord = m as unknown as Record<string, unknown>;
      for (const key of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap']) {
        const tex = matRecord[key];
        if (tex && typeof (tex as THREE.Texture).dispose === 'function') {
          (tex as THREE.Texture).dispose();
        }
      }
      m.dispose();
    }
  });
}

function colorToHex(color: THREE.Color | null | undefined): string {
  return color ? `#${color.getHexString()}` : '#ffffff';
}

interface Studio3DTabProps {
  externalModel?: {
    name: string;
    bytes: Uint8Array;
    amtBytes?: Uint8Array;
    selectedAmgIndices?: number[];
    defaultAllAmg?: boolean;
    appendToScene?: boolean;
    requestId: number;
  } | null;
  onOpenConverter?: (name: string, bytes: Uint8Array) => void;
  onBackToScanner?: () => void;
}

export function Studio3DTab({
  externalModel,
  onOpenConverter,
  onBackToScanner,
}: Studio3DTabProps = {}) {
  const mountRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const extraFileInputRef = useRef<HTMLInputElement>(null);
  const textureInputRef = useRef<HTMLInputElement>(null);

  const sceneApiRef = useRef<{
    setModel: (model: THREE.Object3D, label: string, clips?: THREE.AnimationClip[]) => void;
    addExtraModel: (obj: THREE.Object3D, label: string, offsetX?: number) => void;
    addPrimitive: (kind: 'box' | 'sphere' | 'cylinder' | 'plane') => void;
    duplicateSelectedPart: () => void;
    deleteSelectedPart: () => void;
    selectPart: (uuid: string | null) => void;
    togglePartVisible: (uuid: string) => void;
    updatePartTransform: (patch: Partial<Pick<PartTransform, 'px' | 'py' | 'pz' | 'rx' | 'ry' | 'rz' | 'scale' | 'wireframe' | 'visible'>>) => void;
    updatePartColor: (hex: string) => void;
    restorePartColor: () => void;
    applyPartTexture: (file: File) => void;
    restorePartTexture: () => void;
    resetSelectedPart: () => void;
    setGlobalScale: (s: number) => void;
    setGlobalWireframe: (enabled: boolean) => void;
    setColorMode: (mode: ColorMode) => void;
    setGizmoMode: (mode: GizmoMode) => void;
    setLightingPreset: (preset: LightingPreset) => void;
    goCameraPreset: (preset: CameraPreset) => void;
    setClipIndex: (idx: number) => void;
    setAnimPlaying: (playing: boolean) => void;
    setAnimTime: (time: number) => void;
    setAnimSpeed: (speed: number) => void;
    captureScreenshot: () => void;
    resetAll: () => void;
    exportGlb: () => void;
    exportObj: () => void;
  } | null>(null);

  const [hasModel, setHasModel] = useState(false);
  const [modelName, setModelName] = useState<string>('');
  const [statsText, setStatsText] = useState<string>('Carregue .amb/.amo, .glb, .gltf ou .obj (+ .mtl)');
  const [status, setStatus] = useState<string>('');
  const [error, setError] = useState<string | null>(null);

  const [dockOpen, setDockOpen] = useState(true);
  const [dockTab, setDockTab] = useState<DockTab>('general');
  const [dragging, setDragging] = useState(false);

  const [globalScale, setGlobalScale] = useState(1);
  const [globalWire, setGlobalWire] = useState(false);
  const [lighting, setLighting] = useState<LightingPreset>('studio');
  const [colorMode, setColorMode] = useState<ColorMode>('colored');
  const [gizmoMode, setGizmoMode] = useState<GizmoMode>('translate');

  // PS2 decode diagnostics & live options for active externalModel
  const [ps2Info, setPs2Info] = useState<{
    texCount: number;
    colorTexCount: number;
    amgSlotCount: number;
    amgSlotsMeta: Array<{ index: number; tris: number }>;
  } | null>(null);
  const [ps2AmgSlot, setPs2AmgSlot] = useState<number | 'auto' | 'all'>('auto');
  const [ps2FlipV, setPs2FlipV] = useState<boolean>(false);
  const [ps2Csm1, setPs2Csm1] = useState<boolean>(false);
  const [ps2NibbleSwap, setPs2NibbleSwap] = useState<boolean>(false);
  const [ps2FrontOnly, setPs2FrontOnly] = useState<boolean>(false);

  const [parts, setParts] = useState<PartItem[]>([]);
  const [selectedPartId, setSelectedPartId] = useState<string | null>(null);
  const [selectedTransform, setSelectedTransform] = useState<PartTransform | null>(null);

  // Animations state
  const [clips, setClips] = useState<Array<{ name: string; duration: number }>>([]);
  const [activeClipIdx, setActiveClipIdx] = useState(0);
  const [animPlaying, setAnimPlaying] = useState(false);
  const [animTime, setAnimTime] = useState(0);
  const [animSpeed, setAnimSpeed] = useState(1);

  useEffect(() => {
    const container = mountRef.current;
    if (!container) return;

    const isSoftwareGl = detectSoftwareWebGL();
    const renderer = new THREE.WebGLRenderer({
      antialias: !isSoftwareGl,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareGl ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareGl;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    container.appendChild(renderer.domElement);

    const maxAniso = renderer.capabilities.getMaxAnisotropy();

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0x0b0e14);
    scene.fog = new THREE.Fog(0x0b0e14, 60, 240);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envTex = pmremGenerator.fromScene(roomEnv, 0.04).texture;
    scene.environment = envTex;
    roomEnv.dispose();
    pmremGenerator.dispose();

    const camera = new THREE.PerspectiveCamera(48, 1, 0.01, 5000);
    camera.position.set(3.2, 2.2, 4.2);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !isSoftwareGl;
    controls.dampingFactor = 0.08;

    const transformControls = new TransformControls(camera, renderer.domElement);
    transformControls.setMode('translate');
    transformControls.setSize(0.75);
    const gizmoHelper = transformControls.getHelper();
    scene.add(gizmoHelper);
    let gizmoDragging = false;
    let lastGizmoDragEnd = 0;

    const hemiLight = new THREE.HemisphereLight(0xdcebff, 0x2b3347, 1.35);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff4e2, 2.0);
    keyLight.position.set(5, 8, 6);
    if (!isSoftwareGl) {
      keyLight.castShadow = true;
      keyLight.shadow.mapSize.set(1024, 1024);
      keyLight.shadow.camera.near = 0.5;
      keyLight.shadow.camera.far = 60;
      keyLight.shadow.camera.left = -16;
      keyLight.shadow.camera.right = 16;
      keyLight.shadow.camera.top = 16;
      keyLight.shadow.camera.bottom = -16;
      keyLight.shadow.bias = -0.0005;
      keyLight.shadow.normalBias = 0.02;
    }
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x60a5fa, 0.9);
    rimLight.position.set(-5, 4, -5);
    scene.add(rimLight);

    let grid = new THREE.GridHelper(40, 40, 0x2f3b52, 0x1a2130);
    const applyGridOffset = (g: THREE.GridHelper) => {
      const gm = Array.isArray(g.material) ? g.material : [g.material];
      for (const m of gm) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = -1;
        m.polygonOffsetUnits = -1;
      }
    };
    applyGridOffset(grid);
    scene.add(grid);

    const axes = new THREE.AxesHelper(1.2);
    axes.position.y = 0.005;
    scene.add(axes);

    let selectionBox: THREE.BoxHelper | null = null;
    let currentModel: THREE.Object3D | null = null;
    let meshList: THREE.Mesh[] = [];
    let selectedMesh: THREE.Mesh | null = null;

    const originalTransforms = new Map<string, OriginalTransform>();
    const originalMaterials = new Map<THREE.Material, OriginalMaterialState>();
    const customTextures = new Map<string, THREE.Texture>();

    // Animation mixer state
    let mixer: THREE.AnimationMixer | null = null;
    let animClips: THREE.AnimationClip[] = [];
    let currentAction: THREE.AnimationAction | null = null;
    let isPlaying = false;
    let speed = 1;
    let lastTimeUiSync = 0;

    // Camera transition state
    let camAnimating = false;
    let lastFrameTimestamp = performance.now();

    if (!isSoftwareGl) {
      renderer.compile(scene, camera);
    }

    let frameId = 0;
    let renderBusy = false;
    let renderDirty = false;
    let disposed = false;

    const updateSelectionBox = () => {
      if (selectionBox) {
        selectionBox.update();
      }
    };

    const syncSelectedTransformUi = (mesh: THREE.Mesh | null) => {
      if (!mesh) {
        setSelectedTransform(null);
        return;
      }
      const firstMat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as
        | THREE.MeshStandardMaterial
        | undefined;
      setSelectedTransform({
        px: Number(mesh.position.x.toFixed(2)),
        py: Number(mesh.position.y.toFixed(2)),
        pz: Number(mesh.position.z.toFixed(2)),
        rx: Number(THREE.MathUtils.radToDeg(mesh.rotation.x).toFixed(0)),
        ry: Number(THREE.MathUtils.radToDeg(mesh.rotation.y).toFixed(0)),
        rz: Number(THREE.MathUtils.radToDeg(mesh.rotation.z).toFixed(0)),
        scale: Number(mesh.scale.x.toFixed(2)),
        color: colorToHex(firstMat?.color),
        wireframe: Boolean(firstMat?.wireframe),
        visible: mesh.visible,
        hasCustomTexture: customTextures.has(mesh.uuid),
      });
    };

    const syncPartsUi = () => {
      setParts(
        meshList.map((m, idx) => ({
          id: m.uuid,
          name: m.name || `Parte ${idx + 1}`,
          tris: getMeshTris(m),
          visible: m.visible,
        })),
      );
    };

    const afterDraw = (cb: () => void) => {
      const gl = renderer.getContext() as WebGL2RenderingContext;
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      gl.flush();
      const poll = () => {
        if (disposed) {
          if (sync) gl.deleteSync(sync);
          return;
        }
        const st = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
        if (st === gl.UNSIGNALED) {
          frameId = window.setTimeout(poll, 5);
        } else {
          if (sync) gl.deleteSync(sync);
          frameId = window.setTimeout(cb, 80);
        }
      };
      frameId = window.setTimeout(poll, 5);
    };

    const requestRender = () => {
      if (disposed) return;
      if (renderBusy) {
        renderDirty = true;
        return;
      }
      renderBusy = true;
      frameId = window.requestAnimationFrame((now) => {
        if (disposed) return;
        renderDirty = false;

        const dt = Math.min(0.1, Math.max(0.001, (now - lastFrameTimestamp) / 1000));
        lastFrameTimestamp = now;

        let needsMoreFrames = false;

        if (mixer && currentAction && isPlaying) {
          mixer.update(dt * speed);
          needsMoreFrames = true;
          if (now - lastTimeUiSync > 120) {
            lastTimeUiSync = now;
            const clipLen = currentAction.getClip().duration || 1;
            setAnimTime(((currentAction.time % clipLen) + clipLen) % clipLen);
          }
        }

        if (camAnimating) {
          const alpha = 1 - Math.exp(-8 * dt);
          camera.position.lerp(_camGoalPos, alpha);
          controls.target.lerp(_camGoalTarget, alpha);
          if (
            camera.position.distanceTo(_camGoalPos) < 0.01 &&
            controls.target.distanceTo(_camGoalTarget) < 0.01
          ) {
            camera.position.copy(_camGoalPos);
            controls.target.copy(_camGoalTarget);
            camAnimating = false;
          } else {
            needsMoreFrames = true;
          }
        }

        const dampingActive = controls.update();
        if (dampingActive) needsMoreFrames = true;

        updateSelectionBox();
        renderer.render(scene, camera);

        const done = () => {
          renderBusy = false;
          if (renderDirty || needsMoreFrames) {
            requestRender();
          }
        };
        if (isSoftwareGl) {
          afterDraw(done);
        } else {
          done();
        }
      });
    };

    controls.addEventListener('change', requestRender);
    controls.addEventListener('start', () => {
      camAnimating = false;
    });

    const resize = () => {
      const w = container.clientWidth;
      const h = container.clientHeight;
      if (w === 0 || h === 0) return;
      renderer.setSize(w, h, false);
      renderer.domElement.style.width = '100%';
      renderer.domElement.style.height = '100%';
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      requestRender();
    };

    const observer = new ResizeObserver(resize);
    observer.observe(container);
    resize();

    const setSelection = (mesh: THREE.Mesh | null) => {
      selectedMesh = mesh;
      if (selectionBox) {
        scene.remove(selectionBox);
        selectionBox.dispose();
        selectionBox = null;
      }
      if (mesh) {
        selectionBox = new THREE.BoxHelper(mesh, 0x3b82f6);
        scene.add(selectionBox);
        transformControls.attach(mesh);
        setSelectedPartId(mesh.uuid);
        syncSelectedTransformUi(mesh);
      } else {
        transformControls.detach();
        setSelectedPartId(null);
        setSelectedTransform(null);
      }
      requestRender();
    };

    const onDraggingChanged = (ev: { value: unknown }) => {
      gizmoDragging = Boolean(ev.value);
      controls.enabled = !gizmoDragging;
      if (!gizmoDragging) {
        lastGizmoDragEnd = performance.now();
      }
      requestRender();
    };
    const onObjectChange = () => {
      updateSelectionBox();
      if (selectedMesh) syncSelectedTransformUi(selectedMesh);
      requestRender();
    };
    transformControls.addEventListener('dragging-changed', onDraggingChanged);
    transformControls.addEventListener('objectChange', onObjectChange);

    // Raycast click-to-select (distinguish click from orbit/gizmo drag)
    const raycaster = new THREE.Raycaster();
    let pointerDownPos = { x: 0, y: 0 };
    const onPointerDown = (ev: PointerEvent) => {
      pointerDownPos = { x: ev.clientX, y: ev.clientY };
    };
    const onPointerUp = (ev: PointerEvent) => {
      if (gizmoDragging || performance.now() - lastGizmoDragEnd < 180) return;
      const moved = Math.hypot(ev.clientX - pointerDownPos.x, ev.clientY - pointerDownPos.y);
      if (moved > 5 || !currentModel) return;
      const rect = renderer.domElement.getBoundingClientRect();
      _ndc.x = ((ev.clientX - rect.left) / rect.width) * 2 - 1;
      _ndc.y = -((ev.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(_ndc, camera);
      const hits = raycaster.intersectObjects(meshList.filter((m) => m.visible), false);
      if (hits.length > 0) {
        const hitMesh = hits[0].object as THREE.Mesh;
        setSelection(hitMesh);
        setDockOpen(true);
        setDockTab('transform');
      } else {
        setSelection(null);
      }
    };
    renderer.domElement.addEventListener('pointerdown', onPointerDown);
    renderer.domElement.addEventListener('pointerup', onPointerUp);

    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.target instanceof HTMLInputElement || ev.target instanceof HTMLSelectElement) return;
      if (ev.key === 'g' || ev.key === 'G') {
        transformControls.setMode('translate');
        setGizmoMode('translate');
        requestRender();
      } else if (ev.key === 'r' || ev.key === 'R') {
        transformControls.setMode('rotate');
        setGizmoMode('rotate');
        requestRender();
      } else if (ev.key === 's' || ev.key === 'S') {
        transformControls.setMode('scale');
        setGizmoMode('scale');
        requestRender();
      } else if (ev.key === 'Escape') {
        setSelection(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);

    const frameObject = (obj: THREE.Object3D, preset: CameraPreset = 'iso', smooth = false) => {
      _box.setFromObject(obj);
      if (_box.isEmpty()) return;
      _box.getSize(_size);
      _box.getCenter(_center);
      const radius = Math.max(_size.x, _size.y, _size.z) * 0.5 || 1;
      const dist = (radius / Math.sin(THREE.MathUtils.degToRad(camera.fov * 0.5))) * 1.35;

      const offset = new THREE.Vector3(0.85, 0.5, 1);
      if (preset === 'front') offset.set(0, 0.15, 1);
      else if (preset === 'back') offset.set(0, 0.15, -1);
      else if (preset === 'side') offset.set(1, 0.15, 0);
      else if (preset === 'top') offset.set(0, 1, 0.08);
      offset.normalize().multiplyScalar(dist);

      _camGoalTarget.copy(_center);
      _camGoalPos.copy(_center).add(offset);

      camera.near = Math.max(dist / 1000, 0.001);
      camera.far = Math.max(dist * 25, 100);
      camera.updateProjectionMatrix();

      if (smooth) {
        camAnimating = true;
      } else {
        camAnimating = false;
        camera.position.copy(_camGoalPos);
        controls.target.copy(_camGoalTarget);
        controls.update();
      }
      requestRender();
    };

    const clearModel = () => {
      setSelection(null);
      if (mixer) {
        mixer.stopAllAction();
        mixer = null;
      }
      currentAction = null;
      animClips = [];
      isPlaying = false;
      setClips([]);
      setActiveClipIdx(0);
      setAnimPlaying(false);
      setAnimTime(0);

      for (const tex of customTextures.values()) {
        tex.dispose();
      }
      customTextures.clear();

      if (currentModel) {
        scene.remove(currentModel);
        disposeObjectTree(currentModel);
        currentModel = null;
      }
      meshList = [];
      originalTransforms.clear();
      originalMaterials.clear();
      setParts([]);
      setHasModel(false);
      setModelName('');
      setStatsText('Carregue .glb, .gltf ou .obj (+ .mtl)');
      requestRender();
    };

    const applyLightingPreset = (preset: LightingPreset) => {
      setLighting(preset);
      scene.remove(grid);
      grid.dispose();

      if (preset === 'day') {
        scene.background = new THREE.Color(0xc8dcf2);
        scene.fog = new THREE.Fog(0xc8dcf2, 70, 260);
        hemiLight.color.setHex(0xffffff);
        hemiLight.groundColor.setHex(0x889977);
        hemiLight.intensity = 1.4;
        keyLight.color.setHex(0xfff5e4);
        keyLight.intensity = 2.1;
        rimLight.color.setHex(0x99ccff);
        rimLight.intensity = 0.6;
        grid = new THREE.GridHelper(40, 40, 0x6f87a3, 0x9cb4cf);
      } else if (preset === 'contrast') {
        scene.background = new THREE.Color(0x050608);
        scene.fog = new THREE.Fog(0x050608, 55, 220);
        hemiLight.color.setHex(0x334466);
        hemiLight.groundColor.setHex(0x080a0f);
        hemiLight.intensity = 0.55;
        keyLight.color.setHex(0xffe0b2);
        keyLight.intensity = 2.6;
        rimLight.color.setHex(0x38bdf8);
        rimLight.intensity = 1.6;
        grid = new THREE.GridHelper(40, 40, 0x2a3342, 0x131820);
      } else {
        scene.background = new THREE.Color(0x0b0e14);
        scene.fog = new THREE.Fog(0x0b0e14, 60, 240);
        hemiLight.color.setHex(0xcfe0ff);
        hemiLight.groundColor.setHex(0x1e2433);
        hemiLight.intensity = 1.1;
        keyLight.color.setHex(0xfff1dc);
        keyLight.intensity = 1.8;
        rimLight.color.setHex(0x60a5fa);
        rimLight.intensity = 0.9;
        grid = new THREE.GridHelper(40, 40, 0x2f3b52, 0x1a2130);
      }
      applyGridOffset(grid);
      scene.add(grid);
      requestRender();
    };

    const activateClip = (idx: number) => {
      if (!mixer || !animClips[idx]) return;
      if (currentAction) currentAction.stop();
      currentAction = mixer.clipAction(animClips[idx]);
      currentAction.reset().play();
      currentAction.paused = !isPlaying;
      setActiveClipIdx(idx);
      setAnimTime(0);
      requestRender();
    };

    sceneApiRef.current = {
      setModel(model: THREE.Object3D, label: string, loadedClips: THREE.AnimationClip[] = []) {
        clearModel();
        currentModel = model;
        let totalTris = 0;

        model.traverse((obj) => {
          const mesh = obj as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (!isSoftwareGl) {
            mesh.castShadow = true;
            mesh.receiveShadow = true;
          }
          meshList.push(mesh);
          totalTris += getMeshTris(mesh);
          originalTransforms.set(mesh.uuid, {
            pos: mesh.position.clone(),
            rot: mesh.rotation.clone(),
            scale: mesh.scale.clone(),
          });
          eachMaterial(mesh, (mat) => {
            if (!originalMaterials.has(mat)) {
              const std = mat as THREE.MeshStandardMaterial;
              originalMaterials.set(mat, {
                color: std.color ? std.color.clone() : null,
                map: std.map ?? null,
                wireframe: Boolean(std.wireframe),
              });
            }
          });
        });

        scene.add(model);
        frameObject(model, 'iso', false);

        if (loadedClips.length > 0) {
          animClips = loadedClips;
          mixer = new THREE.AnimationMixer(model);
          setClips(loadedClips.map((c, i) => ({ name: c.name || `Animação ${i + 1}`, duration: c.duration })));
          isPlaying = false;
          setAnimPlaying(false);
          activateClip(0);
        }

        syncPartsUi();
        setHasModel(true);
        setModelName(label);
        setStatsText(`${meshList.length} parte(s) • ${totalTris.toLocaleString('pt-BR')} triângulos`);
        setGlobalScale(1);
        setGlobalWire(false);
        setError(null);
        setStatus(`"${label}" carregado. Clique em qualquer parte para mover com as setas 3D (G/R/S).`);
        requestRender();
      },
      addExtraModel(obj: THREE.Object3D, label: string, offsetX = 1.8) {
        if (!currentModel) {
          this.setModel(obj, label);
          return;
        }
        const wrapper = new THREE.Group();
        wrapper.name = label.replace(/\.[^.]+$/, '') || 'extra';
        wrapper.add(obj);
        // Keep stage pieces aligned at origin; place characters/objects beside existing model
        wrapper.position.set(offsetX, 0, 0);
        currentModel.add(wrapper);
        let firstMesh: THREE.Mesh | null = null;
        let totalTris = 0;
        wrapper.traverse((child) => {
          const mesh = child as THREE.Mesh;
          if (!mesh.isMesh) return;
          if (!firstMesh) firstMesh = mesh;
          meshList.push(mesh);
          originalTransforms.set(mesh.uuid, {
            pos: mesh.position.clone(),
            rot: mesh.rotation.clone(),
            scale: mesh.scale.clone(),
          });
          eachMaterial(mesh, (mat) => {
            if (!originalMaterials.has(mat)) {
              const std = mat as THREE.MeshStandardMaterial;
              originalMaterials.set(mat, {
                color: std.color ? std.color.clone() : null,
                map: std.map ?? null,
                wireframe: Boolean(std.wireframe),
              });
            }
          });
        });
        for (const m of meshList) totalTris += getMeshTris(m);
        syncPartsUi();
        setStatsText(`${meshList.length} parte(s) • ${totalTris.toLocaleString('pt-BR')} triângulos`);
        if (firstMesh) {
          setSelection(firstMesh);
          setDockTab('transform');
        }
        setStatus(`"${label}" adicionado à cena! Arraste as setas 3D para posicionar.`);
        requestRender();
      },
      addPrimitive(kind: 'box' | 'sphere' | 'cylinder' | 'plane') {
        if (!currentModel) {
          const root = new THREE.Group();
          root.name = 'cena_custom';
          this.setModel(root, 'Cena livre');
        }
        if (!currentModel) return;
        let geo: THREE.BufferGeometry;
        let label = 'Objeto';
        let color = 0x38bdf8;
        if (kind === 'box') {
          geo = new THREE.BoxGeometry(0.8, 0.8, 0.8);
          label = 'Cubo';
          color = 0x60a5fa;
        } else if (kind === 'sphere') {
          geo = new THREE.SphereGeometry(0.45, 24, 16);
          label = 'Esfera';
          color = 0xf472b6;
        } else if (kind === 'cylinder') {
          geo = new THREE.CylinderGeometry(0.35, 0.35, 0.9, 20);
          label = 'Cilindro';
          color = 0x34d399;
        } else {
          geo = new THREE.PlaneGeometry(5, 5);
          geo.rotateX(-Math.PI / 2);
          label = 'Chão';
          color = 0x475569;
        }
        const mat = new THREE.MeshStandardMaterial({
          color,
          roughness: 0.72,
          metalness: 0.0,
          side: kind === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.name = `${label}_${meshList.length + 1}`;
        mesh.position.set(kind === 'plane' ? 0 : 1.5, kind === 'plane' ? 0 : 0.45, 0);
        mesh.userData.partColorHex = color;
        currentModel.add(mesh);
        meshList.push(mesh);
        originalTransforms.set(mesh.uuid, {
          pos: mesh.position.clone(),
          rot: mesh.rotation.clone(),
          scale: mesh.scale.clone(),
        });
        originalMaterials.set(mat, { color: mat.color.clone(), map: null, wireframe: false });
        let totalTris = 0;
        for (const m of meshList) totalTris += getMeshTris(m);
        syncPartsUi();
        setHasModel(true);
        setStatsText(`${meshList.length} parte(s) • ${totalTris.toLocaleString('pt-BR')} triângulos`);
        setSelection(mesh);
        setDockOpen(true);
        setDockTab('transform');
        setStatus(`${label} adicionado! Arraste as setas 3D para posicionar.`);
        requestRender();
      },
      duplicateSelectedPart() {
        if (!selectedMesh || !selectedMesh.parent) return;
        const clone = selectedMesh.clone();
        clone.geometry = selectedMesh.geometry.clone();
        clone.material = Array.isArray(selectedMesh.material)
          ? selectedMesh.material.map((m) => m.clone())
          : selectedMesh.material.clone();
        clone.name = `${selectedMesh.name || 'parte'}_copia`;
        clone.position.x += 0.5;
        selectedMesh.parent.add(clone);
        meshList.push(clone);
        originalTransforms.set(clone.uuid, {
          pos: clone.position.clone(),
          rot: clone.rotation.clone(),
          scale: clone.scale.clone(),
        });
        eachMaterial(clone, (mat) => {
          const std = mat as THREE.MeshStandardMaterial;
          originalMaterials.set(mat, {
            color: std.color ? std.color.clone() : null,
            map: std.map ?? null,
            wireframe: Boolean(std.wireframe),
          });
        });
        let totalTris = 0;
        for (const m of meshList) totalTris += getMeshTris(m);
        syncPartsUi();
        setStatsText(`${meshList.length} parte(s) • ${totalTris.toLocaleString('pt-BR')} triângulos`);
        setSelection(clone);
        setStatus(`"${clone.name}" duplicado.`);
        requestRender();
      },
      deleteSelectedPart() {
        if (!selectedMesh || !selectedMesh.parent) return;
        const target = selectedMesh;
        const parent = target.parent;
        if (!parent) return;
        const name = target.name;
        setSelection(null);
        parent.remove(target);
        disposeObjectTree(target);
        meshList = meshList.filter((m) => m !== target);
        originalTransforms.delete(target.uuid);
        let totalTris = 0;
        for (const m of meshList) totalTris += getMeshTris(m);
        syncPartsUi();
        setStatsText(`${meshList.length} parte(s) • ${totalTris.toLocaleString('pt-BR')} triângulos`);
        setStatus(`"${name}" removido da cena.`);
        requestRender();
      },
      selectPart(uuid: string | null) {
        if (!uuid) {
          setSelection(null);
          return;
        }
        const mesh = meshList.find((m) => m.uuid === uuid) ?? null;
        setSelection(mesh);
        if (mesh) setDockTab('transform');
      },
      togglePartVisible(uuid: string) {
        const mesh = meshList.find((m) => m.uuid === uuid);
        if (!mesh) return;
        mesh.visible = !mesh.visible;
        syncPartsUi();
        if (selectedMesh === mesh) syncSelectedTransformUi(mesh);
        requestRender();
      },
      updatePartTransform(patch) {
        if (!selectedMesh) return;
        if (patch.px !== undefined) selectedMesh.position.x = patch.px;
        if (patch.py !== undefined) selectedMesh.position.y = patch.py;
        if (patch.pz !== undefined) selectedMesh.position.z = patch.pz;
        if (patch.rx !== undefined) selectedMesh.rotation.x = THREE.MathUtils.degToRad(patch.rx);
        if (patch.ry !== undefined) selectedMesh.rotation.y = THREE.MathUtils.degToRad(patch.ry);
        if (patch.rz !== undefined) selectedMesh.rotation.z = THREE.MathUtils.degToRad(patch.rz);
        if (patch.scale !== undefined) selectedMesh.scale.setScalar(patch.scale);
        if (patch.visible !== undefined) {
          selectedMesh.visible = patch.visible;
          syncPartsUi();
        }
        if (patch.wireframe !== undefined) {
          eachMaterial(selectedMesh, (mat) => {
            (mat as THREE.MeshStandardMaterial).wireframe = patch.wireframe!;
          });
        }
        syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      updatePartColor(hex: string) {
        if (!selectedMesh) return;
        const next = new THREE.Color(hex);
        eachMaterial(selectedMesh, (mat) => {
          const std = mat as THREE.MeshStandardMaterial;
          if (std.color) std.color.copy(next);
        });
        syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      restorePartColor() {
        if (!selectedMesh) return;
        eachMaterial(selectedMesh, (mat) => {
          const orig = originalMaterials.get(mat);
          const std = mat as THREE.MeshStandardMaterial;
          if (orig?.color && std.color) std.color.copy(orig.color);
        });
        syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      applyPartTexture(file: File) {
        if (!selectedMesh) return;
        const target = selectedMesh;
        const url = URL.createObjectURL(file);
        new THREE.TextureLoader().load(
          url,
          (tex) => {
            tex.colorSpace = THREE.SRGBColorSpace;
            tex.anisotropy = maxAniso;
            tex.flipY = false;
            tex.needsUpdate = true;
            const prev = customTextures.get(target.uuid);
            if (prev) prev.dispose();
            customTextures.set(target.uuid, tex);
            eachMaterial(target, (mat) => {
              const std = mat as THREE.MeshStandardMaterial;
              std.map = tex;
              std.needsUpdate = true;
            });
            URL.revokeObjectURL(url);
            if (selectedMesh === target) syncSelectedTransformUi(target);
            setStatus(`Textura "${file.name}" aplicada em ${target.name || 'parte selecionada'}.`);
            requestRender();
          },
          undefined,
          () => {
            URL.revokeObjectURL(url);
            setError('Não foi possível carregar a imagem de textura.');
          },
        );
      },
      restorePartTexture() {
        if (!selectedMesh) return;
        const prev = customTextures.get(selectedMesh.uuid);
        if (prev) {
          prev.dispose();
          customTextures.delete(selectedMesh.uuid);
        }
        eachMaterial(selectedMesh, (mat) => {
          const orig = originalMaterials.get(mat);
          const std = mat as THREE.MeshStandardMaterial;
          std.map = orig?.map ?? null;
          std.needsUpdate = true;
        });
        syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      resetSelectedPart() {
        if (!selectedMesh) return;
        const origT = originalTransforms.get(selectedMesh.uuid);
        if (origT) {
          selectedMesh.position.copy(origT.pos);
          selectedMesh.rotation.copy(origT.rot);
          selectedMesh.scale.copy(origT.scale);
        }
        selectedMesh.visible = true;
        const prevTex = customTextures.get(selectedMesh.uuid);
        if (prevTex) {
          prevTex.dispose();
          customTextures.delete(selectedMesh.uuid);
        }
        eachMaterial(selectedMesh, (mat) => {
          const origM = originalMaterials.get(mat);
          const std = mat as THREE.MeshStandardMaterial;
          if (origM) {
            if (origM.color && std.color) std.color.copy(origM.color);
            std.map = origM.map;
            std.wireframe = origM.wireframe;
            std.needsUpdate = true;
          }
        });
        syncPartsUi();
        syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      setGlobalScale(s: number) {
        if (!currentModel) return;
        currentModel.scale.setScalar(s);
        requestRender();
      },
      setGlobalWireframe(enabled: boolean) {
        if (!currentModel) return;
        for (const m of meshList) {
          eachMaterial(m, (mat) => {
            (mat as THREE.MeshStandardMaterial).wireframe = enabled;
          });
        }
        if (selectedMesh) syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      setColorMode(mode: ColorMode) {
        setColorMode(mode);
        if (!currentModel) return;
        for (const mesh of meshList) {
          eachMaterial(mesh, (mat) => {
            const std = mat as THREE.MeshStandardMaterial;
            const orig = originalMaterials.get(mat);
            const ps2Tex = mesh.userData.ps2Texture as THREE.Texture | null | undefined;
            const ps2Cutout = Boolean(mesh.userData.ps2Cutout);
            const partColorHex =
              typeof mesh.userData.partColorHex === 'number'
                ? mesh.userData.partColorHex
                : undefined;

            if (mode === 'textured') {
              const targetMap = ps2Tex ?? orig?.map ?? null;
              std.map = targetMap;
              if (targetMap) {
                std.color.setHex(0xffffff);
                std.alphaTest = ps2Cutout ? 0.35 : 0;
                std.transparent = ps2Cutout;
              } else if (partColorHex !== undefined) {
                std.color.setHex(partColorHex);
                std.alphaTest = 0;
                std.transparent = false;
              } else if (orig?.color) {
                std.color.copy(orig.color);
              }
              std.roughness = 0.78;
            } else if (mode === 'colored') {
              std.map = null;
              std.alphaTest = 0;
              std.transparent = false;
              if (partColorHex !== undefined) {
                std.color.setHex(partColorHex);
              } else {
                const idx = meshList.indexOf(mesh);
                const palette = [
                  0x60a5fa, 0xf472b6, 0xfbbf24, 0x34d399, 0xa78bfa, 0xf97316, 0x38bdf8, 0xf87171,
                ];
                std.color.setHex(palette[Math.max(0, idx) % palette.length]);
              }
              std.roughness = 0.76;
            } else {
              std.map = null;
              std.alphaTest = 0;
              std.transparent = false;
              std.color.setHex(0xd6dde8);
              std.roughness = 0.85;
            }
            std.metalness = 0.0;
            std.needsUpdate = true;
          });
        }
        if (selectedMesh) syncSelectedTransformUi(selectedMesh);
        requestRender();
      },
      setGizmoMode(mode: GizmoMode) {
        transformControls.setMode(mode);
        setGizmoMode(mode);
        requestRender();
      },
      setLightingPreset: applyLightingPreset,
      goCameraPreset(preset: CameraPreset) {
        if (!currentModel) return;
        frameObject(currentModel, preset, true);
      },
      setClipIndex: activateClip,
      setAnimPlaying(playing: boolean) {
        isPlaying = playing;
        setAnimPlaying(playing);
        if (currentAction) {
          currentAction.paused = !playing;
        }
        lastFrameTimestamp = performance.now();
        requestRender();
      },
      setAnimTime(t: number) {
        if (!mixer || !currentAction) return;
        const clipLen = currentAction.getClip().duration || 0.001;
        const clamped = Math.max(0, Math.min(clipLen, t));
        currentAction.time = clamped;
        mixer.update(0);
        setAnimTime(clamped);
        requestRender();
      },
      setAnimSpeed(s: number) {
        speed = s;
        setAnimSpeed(s);
      },
      captureScreenshot() {
        const hadBox = selectionBox?.visible ?? false;
        if (selectionBox) selectionBox.visible = false;
        renderer.render(scene, camera);
        const dataUrl = renderer.domElement.toDataURL('image/png');
        if (selectionBox) selectionBox.visible = hadBox;
        const a = document.createElement('a');
        a.href = dataUrl;
        a.download = `${(modelName || 'estudio_3d').replace(/\.[^.]+$/, '')}_captura.png`;
        a.click();
        setStatus('Print PNG salvo.');
      },
      resetAll() {
        if (!currentModel) return;
        currentModel.scale.setScalar(1);
        setGlobalScale(1);
        setGlobalWire(false);
        for (const mesh of meshList) {
          const origT = originalTransforms.get(mesh.uuid);
          if (origT) {
            mesh.position.copy(origT.pos);
            mesh.rotation.copy(origT.rot);
            mesh.scale.copy(origT.scale);
          }
          mesh.visible = true;
          const prevTex = customTextures.get(mesh.uuid);
          if (prevTex) {
            prevTex.dispose();
            customTextures.delete(mesh.uuid);
          }
          eachMaterial(mesh, (mat) => {
            const origM = originalMaterials.get(mat);
            const std = mat as THREE.MeshStandardMaterial;
            if (origM) {
              if (origM.color && std.color) std.color.copy(origM.color);
              std.map = origM.map;
              std.wireframe = origM.wireframe;
              std.needsUpdate = true;
            }
          });
        }
        syncPartsUi();
        if (selectedMesh) syncSelectedTransformUi(selectedMesh);
        frameObject(currentModel, 'iso', true);
      },
      exportGlb() {
        if (!currentModel) return;
        setError(null);
        setStatus('Exportando GLB…');
        new GLTFExporter().parse(
          currentModel,
          (result) => {
            if (result instanceof ArrayBuffer) {
              downloadBlob(new Blob([result], { type: 'model/gltf-binary' }), 'modelo_editado.glb');
              setStatus('GLB exportado.');
            } else {
              downloadBlob(
                new Blob([JSON.stringify(result, null, 2)], { type: 'application/json' }),
                'modelo_editado.gltf',
              );
              setStatus('GLTF exportado.');
            }
          },
          (err) => {
            setError(`Erro ao exportar GLB: ${err instanceof Error ? err.message : String(err)}`);
            setStatus('');
          },
          { binary: true },
        );
      },
      exportObj() {
        if (!currentModel) return;
        const text = new OBJExporter().parse(currentModel);
        downloadBlob(new Blob([text], { type: 'text/plain' }), 'modelo_editado.obj');
        setStatus('OBJ exportado.');
      },
    };

    requestRender();

    return () => {
      disposed = true;
      window.cancelAnimationFrame(frameId);
      window.clearTimeout(frameId);
      window.removeEventListener('keydown', onKeyDown);
      observer.disconnect();
      transformControls.removeEventListener('dragging-changed', onDraggingChanged);
      transformControls.removeEventListener('objectChange', onObjectChange);
      transformControls.detach();
      transformControls.dispose();
      scene.remove(gizmoHelper);
      renderer.domElement.removeEventListener('pointerdown', onPointerDown);
      renderer.domElement.removeEventListener('pointerup', onPointerUp);
      controls.removeEventListener('change', requestRender);
      controls.dispose();
      clearModel();
      grid.dispose();
      envTex.dispose();
      renderer.dispose();
      if (renderer.domElement.parentElement === container) {
        container.removeChild(renderer.domElement);
      }
      sceneApiRef.current = null;
    };
  }, []);

  // Reset per-model PS2 controls when a brand-new primary externalModel arrives (ignore append requests)
  const lastExtReqRef = useRef<number | null>(null);
  const lastPrimaryModelRef = useRef<NonNullable<Studio3DTabProps['externalModel']> | null>(null);
  const lastAppendedReqRef = useRef<number | null>(null);
  const lastMountedReqRef = useRef<number | null>(null);
  const lastOptionsKeyRef = useRef<string>('');
  useEffect(() => {
    if (!externalModel || lastExtReqRef.current === externalModel.requestId) return;
    lastExtReqRef.current = externalModel.requestId;
    if (externalModel.appendToScene) return;
    lastPrimaryModelRef.current = externalModel;
    const nextSlot =
      externalModel.selectedAmgIndices && externalModel.selectedAmgIndices.length > 0
        ? externalModel.selectedAmgIndices[0]
        : externalModel.defaultAllAmg
          ? 'all'
          : 'auto';
    setPs2AmgSlot(nextSlot);
    setPs2FlipV(false);
    setPs2Csm1(false);
    setPs2NibbleSwap(false);
    setPs2FrontOnly(false);
  }, [externalModel]);

  // Append extra models straight into the active scene once per requestId
  useEffect(() => {
    if (
      !externalModel ||
      !externalModel.appendToScene ||
      !sceneApiRef.current ||
      lastAppendedReqRef.current === externalModel.requestId
    ) {
      return;
    }
    lastAppendedReqRef.current = externalModel.requestId;
    setError(null);
    setStatus(`Adicionando ${externalModel.name} à cena…`);
    try {
      const base = parseBudokaiAsset(externalModel.bytes, externalModel.name);
      if (!base.hasModel) {
        setStatus('');
        setError(
          base.warnings[0] ??
            `"${externalModel.name}" não contém malha 3D decodificável.`,
        );
        return;
      }
      const nonEmptySlots = base.amgSlots.filter((s) => s.totalTriangles > 0);
      const selectedIndices = externalModel.defaultAllAmg
        ? nonEmptySlots.map((s) => s.index)
        : undefined;
      const group = buildThreeGroupFromBudokai(base, selectedIndices, {
        colorMode: 'auto',
      });
      const offsetX = externalModel.defaultAllAmg || group.userData.ps2Role === 'stage' ? 0 : 1.8;
      sceneApiRef.current.addExtraModel(group, externalModel.name, offsetX);
    } catch (err) {
      setStatus('');
      setError(`Erro ao adicionar modelo PS2: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [externalModel]);

  // Mount primary model sent straight from Conversor PS2 / Fases & Etapas (rebuild fresh so tab switches never show disposed geometry)
  useEffect(() => {
    const activeModel = externalModel?.appendToScene ? lastPrimaryModelRef.current : externalModel;
    if (!activeModel || !sceneApiRef.current) return;

    const optionsKey = `${ps2AmgSlot}|${ps2FlipV}|${ps2Csm1}|${ps2NibbleSwap}|${ps2FrontOnly}`;
    if (externalModel?.appendToScene && lastOptionsKeyRef.current === optionsKey) {
      return;
    }
    lastOptionsKeyRef.current = optionsKey;

    const isFreshPrimary =
      Boolean(externalModel) &&
      !externalModel?.appendToScene &&
      lastMountedReqRef.current !== externalModel?.requestId;
    if (isFreshPrimary && externalModel) {
      lastMountedReqRef.current = externalModel.requestId;
    }

    const effectiveAmgSlot = isFreshPrimary && externalModel
      ? externalModel.selectedAmgIndices && externalModel.selectedAmgIndices.length > 0
        ? externalModel.selectedAmgIndices[0]
        : externalModel.defaultAllAmg
          ? 'all'
          : 'auto'
      : ps2AmgSlot;
    const effectiveFlipV = isFreshPrimary ? false : ps2FlipV;
    const effectiveCsm1 = isFreshPrimary ? false : ps2Csm1;
    const effectiveNibble = isFreshPrimary ? false : ps2NibbleSwap;
    const effectiveFrontOnly = isFreshPrimary ? false : ps2FrontOnly;

    setError(null);
    setStatus(`Convertendo ${activeModel.name}…`);
    try {
      const decodeOpts = {
        flipV: effectiveFlipV,
        csm1Unswizzle8bpp: effectiveCsm1,
        nibbleSwap4bpp: effectiveNibble,
      };
      const base = parseBudokaiAsset(activeModel.bytes, activeModel.name, decodeOpts);
      const parsed =
        activeModel.amtBytes && base.textures.length === 0
          ? {
              ...base,
              textures: parseBudokaiAsset(activeModel.amtBytes, 'texturas.amt', decodeOpts)
                .textures,
              hasTextures: true,
            }
          : base;

      if (!parsed.hasModel) {
        setPs2Info(null);
        setStatus('');
        setError(
          parsed.warnings[0] ??
            `"${activeModel.name}" não contém malha 3D decodificável (verifique se é um arquivo .amb/.amo/.amg).`,
        );
        return;
      }

      const nonEmptySlots = parsed.amgSlots.filter((s) => s.totalTriangles > 0);
      const selectedIndices =
        effectiveAmgSlot === 'all'
          ? nonEmptySlots.map((s) => s.index)
          : effectiveAmgSlot === 'auto'
            ? undefined // buildThreeGroupFromBudokai picks all slots for stages or largest non-empty slot otherwise
            : (() => {
                const chosen = parsed.amgSlots.find((s) => s.index === effectiveAmgSlot);
                return chosen && chosen.totalTriangles > 0 ? [chosen.index] : undefined;
              })();

      const group = buildThreeGroupFromBudokai(parsed, selectedIndices, {
        colorMode: 'auto',
        frontSideOnly: effectiveFrontOnly,
      });
      const effectiveMode = (group.userData.ps2EffectiveColorMode as ColorMode) ?? 'colored';
      setColorMode(effectiveMode);
      if (effectiveAmgSlot === 'auto' && group.userData.ps2Role === 'stage' && nonEmptySlots.length > 1) {
        setPs2AmgSlot('all');
      }
      setPs2Info({
        texCount: Number(group.userData.ps2TexCount ?? 0),
        colorTexCount: Number(group.userData.ps2ColorTexCount ?? 0),
        amgSlotCount: Number(group.userData.ps2AmgSlotCount ?? parsed.amgSlots.length),
        amgSlotsMeta: parsed.amgSlots.map((s) => ({ index: s.index, tris: s.totalTriangles })),
      });
      sceneApiRef.current.setModel(group, activeModel.name);
    } catch (err) {
      setPs2Info(null);
      setStatus('');
      setError(`Erro ao abrir modelo PS2: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [externalModel, ps2AmgSlot, ps2FlipV, ps2Csm1, ps2NibbleSwap, ps2FrontOnly]);

  const loadFiles = async (files: File[], appendToScene = false) => {
    const api = sceneApiRef.current;
    if (!api || files.length === 0) return;
    setError(null);

    const modelFile =
      files.find((f) => /\.(glb|gltf|obj|amb|amo|amg)$/i.test(f.name)) ?? files[0];
    const ext = (modelFile.name.split('.').pop() ?? '').toLowerCase();
    const mtlFile = files.find((f) => /\.mtl$/i.test(f.name));

    const mount = (obj: THREE.Object3D, label: string, clipsArr: THREE.AnimationClip[] = []) => {
      if (appendToScene) api.addExtraModel(obj, label);
      else api.setModel(obj, label, clipsArr);
    };

    setStatus(`Carregando ${modelFile.name}…`);
    try {
      if (ext === 'amb' || ext === 'amo' || ext === 'amg') {
        const buf = new Uint8Array(await modelFile.arrayBuffer());
        const parsed = parseBudokaiAsset(buf, modelFile.name);
        if (!parsed.hasModel) {
          setStatus('');
          setError(
            parsed.warnings[0] ??
              'Nenhuma malha 3D decodificável encontrada neste arquivo PS2.',
          );
          return;
        }
        const group = buildThreeGroupFromBudokai(parsed, undefined, { colorMode: 'auto' });
        if (!appendToScene) {
          setColorMode((group.userData.ps2EffectiveColorMode as ColorMode) ?? 'colored');
          const nonEmptyCount = parsed.amgSlots.filter((s) => s.totalTriangles > 0).length;
          setPs2AmgSlot(group.userData.ps2Role === 'stage' && nonEmptyCount > 1 ? 'all' : 'auto');
          setPs2Info({
            texCount: Number(group.userData.ps2TexCount ?? 0),
            colorTexCount: Number(group.userData.ps2ColorTexCount ?? 0),
            amgSlotCount: Number(group.userData.ps2AmgSlotCount ?? parsed.amgSlots.length),
            amgSlotsMeta: parsed.amgSlots.map((s) => ({ index: s.index, tris: s.totalTriangles })),
          });
        }
        mount(group, `${modelFile.name} (PS2)`);
      } else if (ext === 'glb' || ext === 'gltf') {
        const buf = await modelFile.arrayBuffer();
        new GLTFLoader().parse(
          buf,
          '',
          (gltf) => {
            mount(gltf.scene, modelFile.name, gltf.animations ?? []);
          },
          (err) => {
            setStatus('');
            setError(`Erro ao carregar: ${err instanceof Error ? err.message : String(err)}`);
          },
        );
      } else if (ext === 'obj') {
        const objText = await modelFile.text();
        const objLoader = new OBJLoader();
        const blobUrls: string[] = [];

        if (mtlFile) {
          const manager = new THREE.LoadingManager();
          const texMap = new Map<string, string>();
          for (const f of files) {
            if (/\.(png|jpg|jpeg|webp|bmp|tga)$/i.test(f.name)) {
              const u = URL.createObjectURL(f);
              blobUrls.push(u);
              texMap.set(f.name.toLowerCase(), u);
            }
          }
          manager.setURLModifier((url) => {
            const base = url.split(/[\\/]/).pop()?.toLowerCase() ?? '';
            return texMap.get(base) ?? url;
          });

          const mtlText = await mtlFile.text();
          const mtlLoader = new MTLLoader(manager);
          const materials = mtlLoader.parse(mtlText, '');
          materials.preload();
          objLoader.setMaterials(materials);
        }

        const obj = objLoader.parse(objText);
        mount(obj, modelFile.name);
        if (blobUrls.length > 0) {
          window.setTimeout(() => {
            for (const u of blobUrls) URL.revokeObjectURL(u);
          }, 10000);
        }
      } else {
        setStatus('');
        setError('Formato não suportado (use .amb/.amo/.amg, .glb, .gltf ou .obj + .mtl).');
      }
    } catch (err) {
      setStatus('');
      setError(`Erro ao ler arquivo: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    if (list.length > 0) void loadFiles(list, false);
    e.target.value = '';
  };

  const handleExtraFileInput = (e: ChangeEvent<HTMLInputElement>) => {
    const list = Array.from(e.target.files ?? []);
    if (list.length > 0) void loadFiles(list, true);
    e.target.value = '';
  };

  const handleDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setDragging(false);
    const list = Array.from(e.dataTransfer.files ?? []);
    if (list.length > 0) void loadFiles(list);
  };

  const handleTextureInput = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) sceneApiRef.current?.applyPartTexture(file);
    e.target.value = '';
  };

  const activeClip = clips[activeClipIdx] ?? null;

  return (
    <div className="space-y-4">
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".glb,.gltf,.obj,.mtl,.png,.jpg,.jpeg,.webp,.amb,.amo,.amg"
        onChange={handleFileInput}
        className="hidden"
      />
      <input
        ref={extraFileInputRef}
        type="file"
        multiple
        accept=".amb,.amo,.amg,.glb,.gltf,.obj,.mtl,.png,.jpg,.jpeg,.webp"
        onChange={handleExtraFileInput}
        className="hidden"
      />
      <input
        ref={textureInputRef}
        type="file"
        accept=".png,.jpg,.jpeg,.webp"
        onChange={handleTextureInput}
        className="hidden"
      />

      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={handleDrop}
        className={`relative h-[calc(100vh-185px)] min-h-[540px] overflow-hidden rounded-xl border bg-[#0B0E14] transition ${
          dragging ? 'border-[#3B82F6]' : 'border-[#1E2636]'
        }`}
      >
        {/* Dedicated WebGL canvas container */}
        <div ref={mountRef} className="h-full w-full" />

        {/* Minimal top-left spec badge */}
        <div className="pointer-events-none absolute left-4 top-4 rounded-lg border border-[#1E2636] bg-[#0B0E14]/90 px-3 py-2">
          <div className="flex items-center gap-2 text-xs font-medium text-[#E6ECF5]">
            <Box className="h-3.5 w-3.5 text-[#60A5FA]" />
            <span>{modelName || 'Estúdio 3D'}</span>
          </div>
          <div className="mt-0.5 font-mono text-[11px] text-[#7F8EA8]">{statsText}</div>
        </div>

        {/* Empty state prompt */}
        {!hasModel && (
          <div className="pointer-events-none absolute inset-x-0 top-1/4 flex flex-col items-center justify-center px-4 text-center">
            <div className="pointer-events-auto max-w-md rounded-xl border border-[#263248] bg-[#111620]/95 px-6 py-5 shadow-lg">
              {error ? (
                <>
                  <p className="text-sm font-semibold text-amber-200">
                    Este arquivo não contém malha 3D exibível
                  </p>
                  <p className="mt-2 text-xs leading-relaxed text-[#CBD5E1]">{error}</p>
                  <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                    {onBackToScanner && (
                      <button
                        type="button"
                        onClick={onBackToScanner}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-3.5 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
                      >
                        Voltar ao Scanner de Blocos
                      </button>
                    )}
                    {externalModel && onOpenConverter && (
                      <button
                        type="button"
                        onClick={() => onOpenConverter(externalModel.name, externalModel.bytes)}
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-3.5 py-2 text-xs font-medium text-emerald-200 transition hover:bg-emerald-500/25"
                      >
                        Abrir no Conversor PS2
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-[#263248] bg-[#161D2B] px-3.5 py-2 text-xs font-medium text-[#E6ECF5] transition hover:border-[#3B82F6]"
                    >
                      <Upload className="h-3.5 w-3.5" />
                      Outro arquivo
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <p className="text-sm font-medium text-[#E6ECF5]">
                    Arraste um modelo{' '}
                    <code className="font-mono text-[#60A5FA]">.amb/.amo/.amg</code>,{' '}
                    <code className="font-mono text-[#60A5FA]">.glb</code>,{' '}
                    <code className="font-mono text-[#60A5FA]">.gltf</code> ou{' '}
                    <code className="font-mono text-[#60A5FA]">.obj + .mtl</code>
                  </p>
                  <p className="mt-1.5 text-xs text-[#7F8EA8]">
                    Você também pode selecionar texturas{' '}
                    <code className="font-mono">.png/.jpg</code> junto com o{' '}
                    <code className="font-mono">.obj + .mtl</code>.
                  </p>
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="mt-4 inline-flex items-center gap-1.5 rounded-lg bg-[#2563EB] px-4 py-2 text-xs font-medium text-white transition hover:bg-[#3B82F6]"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    Abrir modelo 3D
                  </button>
                </>
              )}
            </div>
          </div>
        )}

        {/* Unified collapsible bottom control dock */}
        <div className="absolute bottom-4 left-1/2 flex w-[min(960px,95%)] -translate-x-1/2 flex-col items-center">
          <button
            type="button"
            onClick={() => setDockOpen((open) => !open)}
            className="mb-1 inline-flex items-center gap-1 rounded-md border border-[#263248] bg-[#111620] px-2.5 py-1 text-[11px] font-medium text-[#9AA8C0] transition hover:text-white"
          >
            {dockOpen ? (
              <>
                <ChevronDown className="h-3.5 w-3.5" />
                Ocultar controles
              </>
            ) : (
              <>
                <ChevronUp className="h-3.5 w-3.5" />
                Mostrar controles
              </>
            )}
          </button>

          {dockOpen && (
            <div className="w-full rounded-xl border border-[#263248] bg-[#111620]/95 shadow-2xl">
              {/* Dock sub-tabs */}
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#1E2636] px-3 py-2">
                <div className="flex flex-wrap items-center gap-1">
                  {[
                    { id: 'general' as const, label: 'Geral' },
                    { id: 'parts' as const, label: `Partes (${parts.length})` },
                    {
                      id: 'transform' as const,
                      label: selectedPartId ? 'Editar Parte •' : 'Editar Parte',
                    },
                    { id: 'animation' as const, label: `Animação (${clips.length})` },
                    { id: 'guide' as const, label: 'Guia', icon: BookOpen },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setDockTab(tab.id)}
                      className={`inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-[11px] font-medium transition ${
                        dockTab === tab.id
                          ? 'bg-[#2563EB] text-white'
                          : 'text-[#8D9CB5] hover:bg-[#192232] hover:text-white'
                      }`}
                    >
                      {tab.id === 'guide' && <BookOpen className="h-3 w-3" />}
                      {tab.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1 rounded-md bg-[#2563EB] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#3B82F6]"
                  >
                    <Upload className="h-3 w-3" />
                    Abrir
                  </button>
                  <button
                    type="button"
                    disabled={!hasModel}
                    onClick={() => sceneApiRef.current?.captureScreenshot()}
                    className="inline-flex items-center gap-1 rounded-md border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#E6ECF5] hover:border-[#3B82F6] disabled:opacity-40"
                    title="Salvar print PNG"
                  >
                    <Camera className="h-3 w-3" />
                    PNG
                  </button>
                  <button
                    type="button"
                    disabled={!hasModel}
                    onClick={() => sceneApiRef.current?.exportGlb()}
                    className="inline-flex items-center gap-1 rounded-md border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#E6ECF5] hover:border-[#3B82F6] disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" />
                    .glb
                  </button>
                  <button
                    type="button"
                    disabled={!hasModel}
                    onClick={() => sceneApiRef.current?.exportObj()}
                    className="inline-flex items-center gap-1 rounded-md border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#E6ECF5] hover:border-[#3B82F6] disabled:opacity-40"
                  >
                    <Download className="h-3 w-3" />
                    .obj
                  </button>
                </div>
              </div>

              {/* Dock panel body */}
              <div className="px-4 py-3">
                {dockTab === 'general' && (
                  <div className="space-y-2.5 text-xs">
                    <div className="flex flex-wrap items-center justify-between gap-2.5">
                      <div className="flex flex-wrap items-center gap-2.5">
                        {/* Color mode switcher */}
                        <div className="flex items-center gap-1 rounded-md border border-[#263248] bg-[#0B0E14] p-0.5">
                          <Palette className="ml-1.5 mr-0.5 h-3.5 w-3.5 text-[#7F8EA8]" />
                          {(
                            [
                              ['colored', 'Colorido'],
                              ['textured', 'Textura PS2'],
                              ['clay', 'Argila'],
                            ] as Array<[ColorMode, string]>
                          ).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              disabled={!hasModel}
                              onClick={() => sceneApiRef.current?.setColorMode(id)}
                              className={`rounded px-2 py-0.5 text-[11px] font-medium transition disabled:opacity-40 ${
                                colorMode === id
                                  ? 'bg-[#2563EB] text-white'
                                  : 'text-[#9AA8C0] hover:text-white'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>

                        <label className="flex items-center gap-1.5 text-[#B6C2D6]">
                          <span>Escala</span>
                          <input
                            type="range"
                            min={0.1}
                            max={5}
                            step={0.05}
                            value={globalScale}
                            disabled={!hasModel}
                            onChange={(e) => {
                              const val = Number.parseFloat(e.target.value);
                              setGlobalScale(val);
                              sceneApiRef.current?.setGlobalScale(val);
                            }}
                            className="w-20 accent-[#3B82F6]"
                          />
                          <span className="w-7 font-mono text-[11px] text-[#E6ECF5]">
                            {globalScale.toFixed(2)}
                          </span>
                        </label>

                        <label className="flex cursor-pointer items-center gap-1 text-[#B6C2D6]">
                          <input
                            type="checkbox"
                            checked={globalWire}
                            disabled={!hasModel}
                            onChange={(e) => {
                              setGlobalWire(e.target.checked);
                              sceneApiRef.current?.setGlobalWireframe(e.target.checked);
                            }}
                            className="accent-[#3B82F6]"
                          />
                          Wire
                        </label>

                        <div className="flex items-center gap-1">
                          <Sun className="mr-0.5 h-3.5 w-3.5 text-[#7F8EA8]" />
                          {(
                            [
                              ['studio', 'Estúdio'],
                              ['day', 'Dia'],
                              ['contrast', 'Contraste'],
                            ] as Array<[LightingPreset, string]>
                          ).map(([id, label]) => (
                            <button
                              key={id}
                              type="button"
                              onClick={() => sceneApiRef.current?.setLightingPreset(id)}
                              className={`rounded px-2 py-0.5 text-[11px] ${
                                lighting === id
                                  ? 'bg-[#1D4ED8] text-white'
                                  : 'bg-[#161D2B] text-[#9AA8C0] hover:text-white'
                              }`}
                            >
                              {label}
                            </button>
                          ))}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1">
                        {(
                          [
                            ['front', 'Frente'],
                            ['side', 'Lado'],
                            ['back', 'Costas'],
                            ['top', 'Cima'],
                          ] as Array<[CameraPreset, string]>
                        ).map(([preset, label]) => (
                          <button
                            key={preset}
                            type="button"
                            disabled={!hasModel}
                            onClick={() => sceneApiRef.current?.goCameraPreset(preset)}
                            className="rounded border border-[#263248] bg-[#161D2B] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-[#3B82F6] disabled:opacity-40"
                          >
                            {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          disabled={!hasModel}
                          onClick={() => sceneApiRef.current?.resetAll()}
                          className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:text-white disabled:opacity-40"
                        >
                          <RotateCcw className="h-3 w-3" />
                          Resetar
                        </button>
                      </div>
                    </div>

                    {/* Add / Place objects bar + PS2 quick-fix strip */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#1E2636] pt-2">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-[#7F8EA8]">
                          <Plus className="h-3 w-3" /> Colocar:
                        </span>
                        {(
                          [
                            ['box', 'Cubo'],
                            ['sphere', 'Esfera'],
                            ['cylinder', 'Cilindro'],
                            ['plane', 'Chão'],
                          ] as const
                        ).map(([kind, label]) => (
                          <button
                            key={kind}
                            type="button"
                            onClick={() => sceneApiRef.current?.addPrimitive(kind)}
                            className="rounded border border-[#263248] bg-[#161D2B] px-2 py-0.5 text-[11px] text-[#CBD5E1] hover:border-[#3B82F6] hover:text-white"
                          >
                            {label}
                          </button>
                        ))}
                        <button
                          type="button"
                          onClick={() => extraFileInputRef.current?.click()}
                          className="inline-flex items-center gap-1 rounded border border-emerald-500/40 bg-emerald-500/15 px-2 py-0.5 text-[11px] text-emerald-200 hover:bg-emerald-500/25"
                          title="Adicionar outro personagem, mapa ou objeto na mesma cena"
                        >
                          <Plus className="h-3 w-3" />
                          Outro modelo
                        </button>
                      </div>

                      {ps2Info && externalModel && (
                        <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="font-mono text-[#7F8EA8]">
                            #AMT:{ps2Info.texCount} ({ps2Info.colorTexCount} cor)
                          </span>
                          {ps2Info.amgSlotCount > 1 && (
                            <>
                              <button
                                type="button"
                                onClick={() => setPs2AmgSlot('all')}
                                className={`rounded border px-1.5 py-0.5 font-medium transition ${
                                  ps2AmgSlot === 'all'
                                    ? 'border-sky-500/60 bg-sky-600/30 text-sky-200'
                                    : 'border-[#263248] bg-[#161D2B] text-[#9AA8C0] hover:border-sky-500/40 hover:text-white'
                                }`}
                                title="Juntar todas as partes #AMG do mapa de uma só vez"
                              >
                                Mapa completo
                              </button>
                              <select
                                value={ps2AmgSlot === 'auto' || ps2AmgSlot === 'all' ? ps2AmgSlot : String(ps2AmgSlot)}
                                onChange={(e) => {
                                  const v = e.target.value;
                                  if (v === 'auto' || v === 'all') setPs2AmgSlot(v);
                                  else setPs2AmgSlot(Number(v));
                                }}
                                className="rounded border border-[#263248] bg-[#0B0E14] px-1.5 py-0.5 font-mono text-[10px] text-[#E6ECF5]"
                                title="Trocar slot #AMG (Auto escolhe o maior não-vazio; TODOS junta todas as malhas do mapa)"
                              >
                                <option value="auto">Auto (maior)</option>
                                <option value="all">
                                  TODOS ({ps2Info.amgSlotsMeta.reduce((acc, s) => acc + s.tris, 0).toLocaleString('pt-BR')}t)
                                </option>
                                {ps2Info.amgSlotsMeta.map((s) => (
                                  <option key={s.index} value={String(s.index)}>
                                    AMG_{s.index} ({s.tris.toLocaleString('pt-BR')}t)
                                  </option>
                                ))}
                              </select>
                            </>
                          )}
                          <button
                            type="button"
                            onClick={() => setPs2FlipV((v) => !v)}
                            className={`rounded border px-1.5 py-0.5 ${
                              ps2FlipV
                                ? 'border-[#3B82F6] bg-[#1D4ED8]/30 text-[#93C5FD]'
                                : 'border-[#263248] bg-[#161D2B] text-[#9AA8C0]'
                            }`}
                            title="Inverter coordenada V da textura (ajuda em olhos/rosto invertidos)"
                          >
                            UV V
                          </button>
                          <button
                            type="button"
                            onClick={() => setPs2Csm1((v) => !v)}
                            className={`rounded border px-1.5 py-0.5 ${
                              ps2Csm1
                                ? 'border-[#3B82F6] bg-[#1D4ED8]/30 text-[#93C5FD]'
                                : 'border-[#263248] bg-[#161D2B] text-[#9AA8C0]'
                            }`}
                            title="Alternar unswizzle CSM1 em texturas 8bpp"
                          >
                            CSM1
                          </button>
                          <button
                            type="button"
                            onClick={() => setPs2NibbleSwap((v) => !v)}
                            className={`rounded border px-1.5 py-0.5 ${
                              ps2NibbleSwap
                                ? 'border-[#3B82F6] bg-[#1D4ED8]/30 text-[#93C5FD]'
                                : 'border-[#263248] bg-[#161D2B] text-[#9AA8C0]'
                            }`}
                            title="Inverter nibbles em texturas 4bpp"
                          >
                            4bpp
                          </button>
                          <button
                            type="button"
                            onClick={() => setPs2FrontOnly((v) => !v)}
                            className={`rounded border px-1.5 py-0.5 ${
                              ps2FrontOnly
                                ? 'border-[#3B82F6] bg-[#1D4ED8]/30 text-[#93C5FD]'
                                : 'border-[#263248] bg-[#161D2B] text-[#9AA8C0]'
                            }`}
                            title="Esconder faces internas (ajuda se houver faixa escura/outline sobre a cabeça)"
                          >
                            Só frente
                          </button>
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {dockTab === 'parts' && (
                  <div className="max-h-36 overflow-y-auto">
                    {parts.length === 0 ? (
                      <div className="text-xs text-[#7F8EA8]">
                        Carregue um modelo para listar e ocultar partes individuais.
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2 md:grid-cols-3">
                        {parts.map((part) => (
                          <div
                            key={part.id}
                            className={`flex items-center justify-between gap-2 rounded-lg border px-2.5 py-1.5 text-xs ${
                              selectedPartId === part.id
                                ? 'border-[#3B82F6] bg-[#172135] text-white'
                                : 'border-[#1E2636] bg-[#0B0E14] text-[#CBD5E1]'
                            }`}
                          >
                            <button
                              type="button"
                              onClick={() => sceneApiRef.current?.selectPart(part.id)}
                              className="min-w-0 flex-1 truncate text-left"
                              title={part.name}
                            >
                              {part.name}
                              <span className="ml-1.5 font-mono text-[10px] text-[#6B7A94]">
                                {part.tris}t
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => sceneApiRef.current?.togglePartVisible(part.id)}
                              className="shrink-0 text-[#7F8EA8] hover:text-white"
                              title={part.visible ? 'Ocultar' : 'Mostrar'}
                            >
                              {part.visible ? (
                                <Eye className="h-3.5 w-3.5" />
                              ) : (
                                <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                              )}
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}

                {dockTab === 'transform' && (
                  <div>
                    {!selectedTransform ? (
                      <div className="text-xs text-[#7F8EA8]">
                        Clique em qualquer parte do modelo 3D (ou escolha na aba{' '}
                        <strong className="text-[#CBD5E1]">Partes</strong>) para mover, girar,
                        escalar, pintar ou trocar textura individualmente.
                      </div>
                    ) : (
                      <div className="space-y-3 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-1.5 text-[#B6C2D6]">
                              Cor
                              <input
                                type="color"
                                value={selectedTransform.color}
                                onChange={(e) => sceneApiRef.current?.updatePartColor(e.target.value)}
                                className="h-6 w-7 cursor-pointer rounded border border-[#263248] bg-transparent"
                              />
                              <button
                                type="button"
                                onClick={() => sceneApiRef.current?.restorePartColor()}
                                className="rounded border border-[#263248] bg-[#161D2B] px-2 py-0.5 text-[11px] text-[#B6C2D6] hover:text-white"
                              >
                                Original
                              </button>
                            </label>

                            <button
                              type="button"
                              onClick={() => textureInputRef.current?.click()}
                              className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2.5 py-1 text-[11px] text-[#E6ECF5] hover:border-[#3B82F6]"
                            >
                              <ImageIcon className="h-3 w-3" />
                              Trocar textura
                            </button>
                            {selectedTransform.hasCustomTexture && (
                              <button
                                type="button"
                                onClick={() => sceneApiRef.current?.restorePartTexture()}
                                className="rounded border border-amber-500/30 bg-amber-500/10 px-2 py-1 text-[11px] text-amber-300"
                              >
                                Remover textura
                              </button>
                            )}

                            <label className="flex cursor-pointer items-center gap-1 text-[#B6C2D6]">
                              <input
                                type="checkbox"
                                checked={selectedTransform.wireframe}
                                onChange={(e) =>
                                  sceneApiRef.current?.updatePartTransform({
                                    wireframe: e.target.checked,
                                  })
                                }
                                className="accent-[#3B82F6]"
                              />
                              Wireframe
                            </label>
                          </div>

                          <div className="flex flex-wrap items-center gap-1.5">
                            {/* Interactive 3D Gizmo mode switcher */}
                            <div className="flex items-center gap-0.5 rounded border border-[#263248] bg-[#0B0E14] p-0.5">
                              {(
                                [
                                  ['translate', 'Mover (G)', Move],
                                  ['rotate', 'Girar (R)', RotateCw],
                                  ['scale', 'Escala (S)', Maximize2],
                                ] as const
                              ).map(([mode, title, Icon]) => (
                                <button
                                  key={mode}
                                  type="button"
                                  title={title}
                                  onClick={() => sceneApiRef.current?.setGizmoMode(mode)}
                                  className={`inline-flex items-center gap-1 rounded px-2 py-0.5 text-[10px] font-medium ${
                                    gizmoMode === mode
                                      ? 'bg-[#2563EB] text-white'
                                      : 'text-[#9AA8C0] hover:text-white'
                                  }`}
                                >
                                  <Icon className="h-3 w-3" />
                                  {mode === 'translate' ? 'Mover' : mode === 'rotate' ? 'Girar' : 'Escala'}
                                </button>
                              ))}
                            </div>
                            <button
                              type="button"
                              onClick={() => sceneApiRef.current?.duplicateSelectedPart()}
                              className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#CBD5E1] hover:border-[#3B82F6]"
                              title="Duplicar parte selecionada"
                            >
                              <Copy className="h-3 w-3" />
                              Duplicar
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                sceneApiRef.current?.updatePartTransform({
                                  visible: !selectedTransform.visible,
                                })
                              }
                              className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#CBD5E1]"
                            >
                              {selectedTransform.visible ? (
                                <>
                                  <EyeOff className="h-3 w-3" /> Ocultar
                                </>
                              ) : (
                                <>
                                  <Eye className="h-3 w-3" /> Mostrar
                                </>
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() => sceneApiRef.current?.resetSelectedPart()}
                              className="inline-flex items-center gap-1 rounded border border-[#263248] bg-[#161D2B] px-2 py-1 text-[11px] text-[#CBD5E1] hover:text-white"
                            >
                              <RotateCcw className="h-3 w-3" />
                              Resetar
                            </button>
                            <button
                              type="button"
                              onClick={() => sceneApiRef.current?.deleteSelectedPart()}
                              className="inline-flex items-center gap-1 rounded border border-rose-500/30 bg-rose-500/10 px-2 py-1 text-[11px] text-rose-300 hover:bg-rose-500/20"
                              title="Remover parte/objeto selecionado da cena"
                            >
                              <Trash2 className="h-3 w-3" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-x-4 gap-y-2 sm:grid-cols-4 lg:grid-cols-7">
                          {(
                            [
                              ['px', 'Pos X', -10, 10, 0.05],
                              ['py', 'Pos Y', -10, 10, 0.05],
                              ['pz', 'Pos Z', -10, 10, 0.05],
                              ['rx', 'Rot X°', -180, 180, 1],
                              ['ry', 'Rot Y°', -180, 180, 1],
                              ['rz', 'Rot Z°', -180, 180, 1],
                              ['scale', 'Escala', 0.1, 4, 0.05],
                            ] as Array<[keyof PartTransform, string, number, number, number]>
                          ).map(([key, label, min, max, step]) => (
                            <label key={key} className="flex flex-col gap-0.5">
                              <div className="flex justify-between text-[10px] text-[#7F8EA8]">
                                <span>{label}</span>
                                <span className="font-mono text-[#E6ECF5]">
                                  {Number(selectedTransform[key])}
                                </span>
                              </div>
                              <input
                                type="range"
                                min={min}
                                max={max}
                                step={step}
                                value={Number(selectedTransform[key])}
                                onChange={(e) =>
                                  sceneApiRef.current?.updatePartTransform({
                                    [key]: Number.parseFloat(e.target.value),
                                  })
                                }
                                className="w-full accent-[#3B82F6]"
                              />
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                {dockTab === 'animation' && (
                  <div className="flex flex-wrap items-center gap-3 text-xs">
                    {clips.length === 0 ? (
                      <div className="text-[#7F8EA8]">
                        Este modelo não possui animações embutidas (arquivos{' '}
                        <code className="font-mono">.glb/.gltf</code> com rig exibem os controles
                        aqui).
                      </div>
                    ) : (
                      <>
                        <button
                          type="button"
                          onClick={() => sceneApiRef.current?.setAnimPlaying(!animPlaying)}
                          className="inline-flex items-center gap-1 rounded-md bg-[#2563EB] px-3 py-1.5 font-medium text-white hover:bg-[#3B82F6]"
                        >
                          {animPlaying ? (
                            <>
                              <Pause className="h-3.5 w-3.5" /> Pausar
                            </>
                          ) : (
                            <>
                              <Play className="h-3.5 w-3.5" /> Play
                            </>
                          )}
                        </button>

                        <select
                          value={activeClipIdx}
                          onChange={(e) =>
                            sceneApiRef.current?.setClipIndex(Number.parseInt(e.target.value, 10))
                          }
                          className="rounded-md border border-[#263248] bg-[#0B0E14] px-2.5 py-1.5 text-xs text-[#E6ECF5]"
                        >
                          {clips.map((c, idx) => (
                            <option key={`${c.name}-${idx}`} value={idx}>
                              {c.name} ({c.duration.toFixed(1)}s)
                            </option>
                          ))}
                        </select>

                        {activeClip && (
                          <label className="flex min-w-[160px] flex-1 items-center gap-2 text-[#B6C2D6]">
                            <input
                              type="range"
                              min={0}
                              max={Math.max(0.01, activeClip.duration)}
                              step={0.01}
                              value={animTime}
                              onChange={(e) =>
                                sceneApiRef.current?.setAnimTime(Number.parseFloat(e.target.value))
                              }
                              className="flex-1 accent-[#3B82F6]"
                            />
                            <span className="w-20 text-right font-mono text-[11px] text-[#E6ECF5]">
                              {animTime.toFixed(2)}s / {activeClip.duration.toFixed(2)}s
                            </span>
                          </label>
                        )}

                        <select
                          value={animSpeed}
                          onChange={(e) =>
                            sceneApiRef.current?.setAnimSpeed(Number.parseFloat(e.target.value))
                          }
                          className="rounded-md border border-[#263248] bg-[#0B0E14] px-2 py-1.5 font-mono text-[11px] text-[#E6ECF5]"
                        >
                          {[0.25, 0.5, 1, 1.5, 2].map((s) => (
                            <option key={s} value={s}>
                              {s}x
                            </option>
                          ))}
                        </select>
                      </>
                    )}
                  </div>
                )}

                {dockTab === 'guide' && (
                  <div className="grid grid-cols-1 gap-2.5 text-xs text-[#9AA8C0] sm:grid-cols-4">
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                      <div className="font-semibold text-[#60A5FA]">1. Extrair do .AFS</div>
                      <p className="mt-1 leading-relaxed">
                        Na aba <strong>Extrator AFS</strong>, abra <code>DATA_CMN.AFS</code> ou{' '}
                        <code>ADX_USA.AFS</code> e baixe os arquivos <code>.amb/.amt/.adx</code>.
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                      <div className="font-semibold text-[#60A5FA]">2. Converter modelo</div>
                      <p className="mt-1 leading-relaxed">
                        Converta os blocos <code>.amb/.amo</code> de Budokai 3 para{' '}
                        <code>.glb/.obj</code> usando ferramentas de modding/Blender da comunidade.
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                      <div className="font-semibold text-[#60A5FA]">3. Editar aqui</div>
                      <p className="mt-1 leading-relaxed">
                        Clique nas partes do corpo ou mapa para mover, girar, escalar, pintar,
                        trocar texturas <code>.png</code> e exportar o novo <code>.glb/.obj</code>.
                      </p>
                    </div>
                    <div className="rounded-lg border border-[#1E2636] bg-[#0B0E14] p-2.5">
                      <div className="font-semibold text-[#60A5FA]">4. Reempacotar</div>
                      <p className="mt-1 leading-relaxed">
                        No <strong>Extrator AFS</strong>, use <strong>Trocar</strong> na entrada e
                        clique em <strong>Baixar novo .AFS</strong> para gerar o arquivo pronto pro
                        PCSX2.
                      </p>
                    </div>
                  </div>
                )}

                {(error || status) && (
                  <div
                    className={`mt-2.5 border-t border-[#1E2636] pt-2 text-[11px] ${
                      error ? 'text-rose-300' : 'text-[#7F8EA8]'
                    }`}
                  >
                    {error ?? status}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
