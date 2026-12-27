import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import type { SpatialCoords, SpatialObject3D } from '../types/nexus';
import {
  AssetManager3D,
  buildProceduralAssembly,
  setObjectOpacity,
} from './assetManager3D';
import { detectSoftwareWebGL } from './deviceCompatibility';

// Pre-allocated math helpers outside the render loop (zero GC churn)
const _raycaster = new THREE.Raycaster();
const _pointer = new THREE.Vector2();
const _dragPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 2);
const _planeHit = new THREE.Vector3();
const _dragOffset = new THREE.Vector3();
const _vec3 = new THREE.Vector3();
const _quat = new THREE.Quaternion();
const _euler = new THREE.Euler();
const _hitMatrix = new THREE.Matrix4();

export interface SpatialEngineCallbacks {
  onSelectObject?: (id: string | null) => void;
  onObjectMoved?: (id: string, position: [number, number, number]) => void;
  onSpatialCoordsUpdate?: (coords: SpatialCoords) => void;
  onXrStateChange?: (active: boolean, mode: 'none' | 'immersive-ar' | 'immersive-vr', note?: string) => void;
  onContextLost?: (lost: boolean) => void;
}

export class SpatialEngine {
  private container: HTMLElement | null = null;
  private renderer: THREE.WebGLRenderer | null = null;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;
  private assetManager = new AssetManager3D();
  private callbacks: SpatialEngineCallbacks = {};
  private isSoftwareGl = false;

  private frameId = 0;
  private disposed = false;
  private isBackground = false;
  private clock = new THREE.Clock();

  setBackgroundThrottled(throttled: boolean) {
    this.isBackground = throttled;
  }

  private selectedId: string | null = null;
  private draggingId: string | null = null;
  private autoRotateId: string | null = null;
  private selectionRing: THREE.Mesh;

  // WebXR state
  private xrSession: XRSession | null = null;
  private xrHitTestSource: XRHitTestSource | null = null;
  private xrRefSpace: XRReferenceSpace | null = null;
  private xrReticle: THREE.Mesh;
  private xrControllers: THREE.Group[] = [];

  // Orientation fallback (3DoF)
  private orientationListener: ((e: DeviceOrientationEvent) => void) | null = null;
  private headingDeg = 0;
  private pitchDeg = 0;
  private trackingState: SpatialCoords['trackingState'] = 'screen-2d';
  private lastCoordsEmit = 0;

  constructor() {
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(55, 16 / 9, 0.05, 50);
    this.camera.position.set(0, 0, 0);

    // Selection ring indicator
    this.selectionRing = new THREE.Mesh(
      new THREE.RingGeometry(0.42, 0.45, 36),
      new THREE.MeshBasicMaterial({
        color: 0x22d3ee,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.75,
      })
    );
    this.selectionRing.rotation.x = -Math.PI / 2;
    this.selectionRing.visible = false;
    this.scene.add(this.selectionRing);

    // WebXR placement reticle
    this.xrReticle = new THREE.Mesh(
      new THREE.RingGeometry(0.11, 0.14, 32).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: 0x38bdf8, side: THREE.DoubleSide })
    );
    this.xrReticle.matrixAutoUpdate = false;
    this.xrReticle.visible = false;
    this.scene.add(this.xrReticle);
  }

  setCallbacks(cb: SpatialEngineCallbacks) {
    this.callbacks = cb;
  }

  mount(container: HTMLElement) {
    if (this.renderer) return;
    this.container = container;
    this.disposed = false;

    const { isSoftwareWebGL } = detectSoftwareWebGL();
    this.isSoftwareGl = isSoftwareWebGL;

    const renderer = new THREE.WebGLRenderer({
      alpha: true,
      antialias: !isSoftwareWebGL,
      powerPreference: 'high-performance',
    });
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setPixelRatio(isSoftwareWebGL ? 1 : Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = !isSoftwareWebGL;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.xr.enabled = true;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    renderer.setSize(width, height);
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();

    renderer.domElement.style.width = '100%';
    renderer.domElement.style.height = '100%';
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.touchAction = 'none';

    container.appendChild(renderer.domElement);
    this.renderer = renderer;

    // Studio Environment Reflection (RoomEnvironment)
    const pmrem = new THREE.PMREMGenerator(renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();

    // 3-point warm/cool lighting rig
    const keyLight = new THREE.DirectionalLight(0xfff4e6, 2.2);
    keyLight.position.set(2.5, 4, 3);
    keyLight.castShadow = !isSoftwareWebGL;
    keyLight.shadow.bias = -0.0005;
    keyLight.shadow.normalBias = 0.02;
    this.scene.add(keyLight);

    const hemiLight = new THREE.HemisphereLight(0xbae6fd, 0x1e293b, 1.1);
    this.scene.add(hemiLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 1.3);
    rimLight.position.set(-3, 2, -2);
    this.scene.add(rimLight);

    if (!isSoftwareWebGL) {
      renderer.compile(this.scene, this.camera);
    }

    // Bind WebGL context events
    renderer.domElement.addEventListener('webglcontextlost', this.handleContextLost);
    renderer.domElement.addEventListener('webglcontextrestored', this.handleContextRestored);

    // Bind pointer events for Screen Overlay raycasting & drag-and-drop
    renderer.domElement.addEventListener('pointerdown', this.onPointerDown);
    renderer.domElement.addEventListener('pointermove', this.onPointerMove);
    renderer.domElement.addEventListener('pointerup', this.onPointerUp);
    window.addEventListener('resize', this.onResize);

    // Bind orientation sensor for 3DoF tracking if available
    this.orientationListener = (e: DeviceOrientationEvent) => {
      if (typeof e.alpha === 'number' && typeof e.beta === 'number') {
        this.headingDeg = Math.round(e.alpha);
        this.pitchDeg = Math.round(e.beta);
        if (!this.xrSession) {
          this.trackingState = 'orientation-3dof';
        }
      }
    };
    window.addEventListener('deviceorientation', this.orientationListener);

    this.setupXRControllers(renderer);
    this.startLoop();
  }

  private setupXRControllers(renderer: THREE.WebGLRenderer) {
    for (let i = 0; i < 2; i++) {
      const controller = renderer.xr.getController(i);
      const beamGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 0, -3),
      ]);
      const beam = new THREE.Line(
        beamGeo,
        new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.7 })
      );
      controller.add(beam);
      controller.addEventListener('select', () => {
        if (this.xrReticle.visible && this.selectedId) {
          const obj = this.assetManager.getSceneObject(this.selectedId);
          if (obj) {
            _vec3.setFromMatrixPosition(this.xrReticle.matrix);
            obj.position.copy(_vec3);
            this.callbacks.onObjectMoved?.(this.selectedId, [obj.position.x, obj.position.y, obj.position.z]);
          }
        }
      });
      this.scene.add(controller);
      this.xrControllers.push(controller);
    }
  }

  private handleContextLost = (e: Event) => {
    e.preventDefault();
    this.callbacks.onContextLost?.(true);
  };

  private handleContextRestored = () => {
    this.callbacks.onContextLost?.(false);
  };

  private onResize = () => {
    if (!this.renderer || !this.container) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    this.camera.aspect = width / Math.max(1, height);
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  };

  private updatePointer(event: PointerEvent) {
    if (!this.renderer) return;
    const rect = this.renderer.domElement.getBoundingClientRect();
    _pointer.x = ((event.clientX - rect.left) / rect.width) * 2 - 1;
    _pointer.y = -((event.clientY - rect.top) / rect.height) * 2 + 1;
  }

  private getSelectableRoots(): THREE.Object3D[] {
    const roots: THREE.Object3D[] = [];
    for (const child of this.scene.children) {
      if (child.userData.nexusObjectId) {
        roots.push(child);
      }
    }
    return roots;
  }

  private findRootId(obj: THREE.Object3D | null): string | null {
    let curr: THREE.Object3D | null = obj;
    while (curr) {
      if (typeof curr.userData.nexusObjectId === 'string') {
        return curr.userData.nexusObjectId;
      }
      curr = curr.parent;
    }
    return null;
  }

  private onPointerDown = (event: PointerEvent) => {
    if (!this.renderer || this.xrSession) return;
    this.updatePointer(event);
    _raycaster.setFromCamera(_pointer, this.camera);
    const hits = _raycaster.intersectObjects(this.getSelectableRoots(), true);

    if (hits.length > 0) {
      const id = this.findRootId(hits[0].object);
      if (id) {
        this.selectedId = id;
        this.draggingId = id;
        this.callbacks.onSelectObject?.(id);

        const targetObj = this.assetManager.getSceneObject(id);
        if (targetObj) {
          _dragPlane.setFromNormalAndCoplanarPoint(
            this.camera.getWorldDirection(_vec3).negate(),
            targetObj.position
          );
          if (_raycaster.ray.intersectPlane(_dragPlane, _planeHit)) {
            _dragOffset.copy(targetObj.position).sub(_planeHit);
          }
        }
      }
    }
  };

  private onPointerMove = (event: PointerEvent) => {
    if (!this.draggingId || !this.renderer || this.xrSession) return;
    this.updatePointer(event);
    _raycaster.setFromCamera(_pointer, this.camera);

    const targetObj = this.assetManager.getSceneObject(this.draggingId);
    if (!targetObj) return;

    if (_raycaster.ray.intersectPlane(_dragPlane, _planeHit)) {
      targetObj.position.copy(_planeHit).add(_dragOffset);
      targetObj.position.x = THREE.MathUtils.clamp(targetObj.position.x, -4, 4);
      targetObj.position.y = THREE.MathUtils.clamp(targetObj.position.y, -2.5, 2.5);
    }
  };

  private onPointerUp = () => {
    if (this.draggingId) {
      const targetObj = this.assetManager.getSceneObject(this.draggingId);
      if (targetObj) {
        this.callbacks.onObjectMoved?.(this.draggingId, [
          Number(targetObj.position.x.toFixed(3)),
          Number(targetObj.position.y.toFixed(3)),
          Number(targetObj.position.z.toFixed(3)),
        ]);
      }
      this.draggingId = null;
    }
  };

  private startLoop() {
    const renderer = this.renderer;
    if (!renderer) return;

    if (this.isSoftwareGl) {
      const afterDraw = (cb: () => void) => {
        const gl = renderer.getContext() as WebGL2RenderingContext;
        const sync = gl.fenceSync ? gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0) : null;
        gl.flush();
        if (!sync) {
          this.frameId = window.setTimeout(cb, 80);
          return;
        }
        const poll = () => {
          if (this.disposed) {
            gl.deleteSync(sync);
            return;
          }
          const state = gl.getSyncParameter(sync, gl.SYNC_STATUS);
          if (state === gl.UNSIGNALED) {
            this.frameId = window.setTimeout(poll, 5);
          } else {
            gl.deleteSync(sync);
            this.frameId = window.setTimeout(cb, 80);
          }
        };
        this.frameId = window.setTimeout(poll, 5);
      };

      const tick = () => {
        if (this.disposed) return;
        if (!this.isBackground) {
          this.stepFrame(this.clock.getDelta());
          renderer.render(this.scene, this.camera);
        }
        afterDraw(tick);
      };
      this.frameId = requestAnimationFrame(tick);
    } else {
      renderer.setAnimationLoop((_time, xrFrame?: XRFrame) => {
        if (this.disposed || this.isBackground) return;
        const delta = this.clock.getDelta();
        this.stepFrame(delta, xrFrame);
        renderer.render(this.scene, this.camera);
      });
    }
  }

  private stepFrame(delta: number, xrFrame?: XRFrame) {
    // Gentle idle spin for newly placed procedural/selected models if enabled
    if (this.autoRotateId) {
      const obj = this.assetManager.getSceneObject(this.autoRotateId);
      if (obj) obj.rotation.y += delta * 0.45;
    }

    // Update selection ring beneath selected model
    if (this.selectedId) {
      const sel = this.assetManager.getSceneObject(this.selectedId);
      if (sel && sel.visible) {
        this.selectionRing.visible = true;
        this.selectionRing.position.set(sel.position.x, sel.position.y - 0.35 * sel.scale.y, sel.position.z);
        this.selectionRing.scale.setScalar(Math.max(0.4, sel.scale.x));
      } else {
        this.selectionRing.visible = false;
      }
    } else {
      this.selectionRing.visible = false;
    }

    // Handle WebXR Hit-Test and 6DoF pose
    if (xrFrame && this.xrRefSpace) {
      const viewerPose = xrFrame.getViewerPose(this.xrRefSpace);
      if (viewerPose) {
        const p = viewerPose.transform.position;
        const o = viewerPose.transform.orientation;
        _quat.set(o.x, o.y, o.z, o.w);
        _euler.setFromQuaternion(_quat, 'YXZ');
        this.headingDeg = Math.round(THREE.MathUtils.radToDeg(_euler.y));
        this.pitchDeg = Math.round(THREE.MathUtils.radToDeg(_euler.x));
        this.emitSpatialCoords(p.x, p.y, p.z, 'xr-6dof');
      }

      if (this.xrHitTestSource) {
        const hitResults = xrFrame.getHitTestResults(this.xrHitTestSource);
        if (hitResults.length > 0) {
          const pose = hitResults[0].getPose(this.xrRefSpace);
          if (pose) {
            this.xrReticle.visible = true;
            _hitMatrix.fromArray(pose.transform.matrix);
            this.xrReticle.matrix.copy(_hitMatrix);
          }
        } else {
          this.xrReticle.visible = false;
        }
      }
    } else {
      this.emitSpatialCoords(0, 0, 0, this.trackingState);
    }
  }

  private emitSpatialCoords(x: number, y: number, z: number, trackingState: SpatialCoords['trackingState']) {
    const now = performance.now();
    if (now - this.lastCoordsEmit < 350) return;
    this.lastCoordsEmit = now;
    this.callbacks.onSpatialCoordsUpdate?.({
      x: Number(x.toFixed(2)),
      y: Number(y.toFixed(2)),
      z: Number(z.toFixed(2)),
      headingDeg: this.headingDeg,
      pitchDeg: this.pitchDeg,
      trackingState,
    });
  }

  async addModelFromFile(meta: SpatialObject3D, file: File) {
    const { group } = await this.assetManager.loadFromFile(file);
    this.attachSceneObject(meta, group);
  }

  addProceduralModel(meta: SpatialObject3D) {
    const group = buildProceduralAssembly(meta.proceduralPreset || 'electric_motor');
    this.attachSceneObject(meta, group);
    this.autoRotateId = meta.id;
  }

  private attachSceneObject(meta: SpatialObject3D, group: THREE.Group) {
    group.userData.nexusObjectId = meta.id;
    group.position.set(...meta.position);
    group.rotation.set(...meta.rotation);
    group.scale.setScalar(meta.scale);
    group.visible = meta.visible;
    setObjectOpacity(group, meta.opacity);

    this.scene.add(group);
    this.assetManager.registerSceneObject(meta.id, group);
    this.selectedId = meta.id;
    this.callbacks.onSelectObject?.(meta.id);
  }

  syncObjectTransform(obj: SpatialObject3D) {
    const sceneObj = this.assetManager.getSceneObject(obj.id);
    if (!sceneObj) return;
    sceneObj.position.set(...obj.position);
    sceneObj.rotation.set(...obj.rotation);
    sceneObj.scale.setScalar(obj.scale);
    sceneObj.visible = obj.visible;
    setObjectOpacity(sceneObj, obj.opacity);
  }

  setSelectedObject(id: string | null) {
    this.selectedId = id;
  }

  removeObject(id: string) {
    const obj = this.assetManager.removeSceneObject(id);
    if (obj) {
      this.scene.remove(obj);
    }
    if (this.selectedId === id) this.selectedId = null;
    if (this.autoRotateId === id) this.autoRotateId = null;
  }

  /**
   * Maps normalized screen anchor (0..1, 0..1) into camera-relative 3D space at depth z = -1.8m.
   */
  screenToWorldPoint(normX: number, normY: number, depth = 1.8): [number, number, number] {
    _pointer.set(normX * 2 - 1, -(normY * 2 - 1));
    _raycaster.setFromCamera(_pointer, this.camera);
    _vec3.copy(_raycaster.ray.direction).multiplyScalar(depth).add(this.camera.position);
    return [
      Number(_vec3.x.toFixed(3)),
      Number(_vec3.y.toFixed(3)),
      Number(_vec3.z.toFixed(3)),
    ];
  }

  async startXR(mode: 'immersive-ar' | 'immersive-vr') {
    if (!this.renderer || !navigator.xr) {
      throw new Error('WebXR API не поддерживается в этом браузере.');
    }

    const supported = await navigator.xr.isSessionSupported(mode);
    if (!supported) {
      throw new Error(`Режим ${mode} не поддерживается данным устройством.`);
    }

    const session = await navigator.xr.requestSession(mode, {
      optionalFeatures: ['local-floor', 'hit-test', 'anchors', 'hand-tracking'],
    });

    this.xrSession = session;
    session.addEventListener('end', () => {
      this.xrSession = null;
      this.xrHitTestSource = null;
      this.xrRefSpace = null;
      this.xrReticle.visible = false;
      this.trackingState = 'screen-2d';
      this.callbacks.onXrStateChange?.(false, 'none', 'XR-сессия завершена');
    });

    await this.renderer.xr.setSession(session);
    this.xrRefSpace = await session.requestReferenceSpace('local');

    if (mode === 'immersive-ar' && session.requestHitTestSource) {
      try {
        const viewerSpace = await session.requestReferenceSpace('viewer');
        this.xrHitTestSource = (await session.requestHitTestSource({ space: viewerSpace })) ?? null;
      } catch {
        this.xrHitTestSource = null;
      }
    }

    this.callbacks.onXrStateChange?.(
      true,
      mode,
      mode === 'immersive-ar' ? 'Активен режим PICO / WebXR Passthrough AR' : 'Активен режим Immersive VR'
    );
  }

  async stopXR() {
    if (this.xrSession) {
      await this.xrSession.end();
    }
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.frameId);
    clearTimeout(this.frameId);

    if (this.orientationListener) {
      window.removeEventListener('deviceorientation', this.orientationListener);
      this.orientationListener = null;
    }
    window.removeEventListener('resize', this.onResize);

    if (this.renderer) {
      this.renderer.setAnimationLoop(null);
      const dom = this.renderer.domElement;
      dom.removeEventListener('webglcontextlost', this.handleContextLost);
      dom.removeEventListener('webglcontextrestored', this.handleContextRestored);
      dom.removeEventListener('pointerdown', this.onPointerDown);
      dom.removeEventListener('pointermove', this.onPointerMove);
      dom.removeEventListener('pointerup', this.onPointerUp);
      if (dom.parentElement) dom.parentElement.removeChild(dom);
      this.renderer.dispose();
      this.renderer = null;
    }

    this.assetManager.clearAll();
  }
}
