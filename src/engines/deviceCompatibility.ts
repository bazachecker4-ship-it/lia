import type { DeviceCapabilities } from '../types/nexus';

function detectPlatform(ua: string): DeviceCapabilities['platform'] {
  if (/PicoBrowser|PICO|A8110|A8210|A9210|Neo 3|Neo3/i.test(ua)) return 'pico';
  if (/Android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua)) return 'ios';
  if (/Windows/i.test(ua)) return 'windows';
  if (/Mac OS X|Macintosh/i.test(ua)) return 'macos';
  if (/Linux/i.test(ua)) return 'linux';
  return 'unknown';
}

export function detectSoftwareWebGL(): { hasWebGL2: boolean; isSoftwareWebGL: boolean } {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return { hasWebGL2: false, isSoftwareWebGL: true };
    const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param) || '');
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    const isSoftwareWebGL = /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
    return { hasWebGL2: isWebGL2, isSoftwareWebGL };
  } catch {
    return { hasWebGL2: false, isSoftwareWebGL: true };
  }
}

export async function probeDeviceCapabilities(): Promise<DeviceCapabilities> {
  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const platform = detectPlatform(ua);
  const isPicoBrowser = platform === 'pico' || /OculusBrowser|Quest/i.test(ua) && /PICO/i.test(ua);

  const hasCameraAPI = Boolean(
    typeof navigator !== 'undefined' &&
      navigator.mediaDevices &&
      typeof navigator.mediaDevices.getUserMedia === 'function'
  );
  const hasMicrophoneAPI = hasCameraAPI;
  const hasWebGPU = typeof navigator !== 'undefined' && 'gpu' in navigator;
  const { hasWebGL2, isSoftwareWebGL } = detectSoftwareWebGL();

  const hasWebXR = typeof navigator !== 'undefined' && 'xr' in navigator && Boolean(navigator.xr);
  let supportsImmersiveVR = false;
  let supportsImmersiveAR = false;

  if (hasWebXR && navigator.xr) {
    try {
      supportsImmersiveAR = await navigator.xr.isSessionSupported('immersive-ar');
    } catch {
      supportsImmersiveAR = false;
    }
    try {
      supportsImmersiveVR = await navigator.xr.isSessionSupported('immersive-vr');
    } catch {
      supportsImmersiveVR = false;
    }
  }

  // Hit test, anchors, and hand tracking depend on AR/VR session support in WebXR
  const supportsHitTest = supportsImmersiveAR;
  const supportsAnchors = supportsImmersiveAR;
  const supportsHandTracking = hasWebXR && (supportsImmersiveAR || supportsImmersiveVR);

  const limitations: string[] = [];
  if (!hasCameraAPI) {
    limitations.push('Браузер не предоставляет доступ к MediaDevices / getUserMedia (требуется HTTPS или совместимый контекст).');
  }
  if (!hasWebXR) {
    limitations.push('WebXR Device API не поддерживается этим браузером. Используется режим экранного 3D-наложения (Screen Overlay).');
  } else if (!supportsImmersiveAR && isPicoBrowser) {
    limitations.push('Системный WebXR Passthrough (immersive-ar) недоступен в текущей версии PICO Browser. Включён совместимый режим.');
  } else if (!supportsImmersiveAR) {
    limitations.push('Immersive AR / Hit Test недоступны на этом устройстве; 3D-объекты размещаются поверх видеопотока камеры.');
  }
  if (isSoftwareWebGL) {
    limitations.push('Обнаружен программный рендеринг WebGL — качество теней и частота 3D-кадров автоматически адаптированы.');
  }

  let recommendedPicoMode: DeviceCapabilities['recommendedPicoMode'] = 'browser_camera';
  if (supportsImmersiveAR) {
    recommendedPicoMode = 'xr_passthrough';
  } else if (hasCameraAPI) {
    recommendedPicoMode = 'browser_camera';
  } else {
    recommendedPicoMode = 'compatible_fallback';
  }

  return {
    platform,
    userAgentSummary: ua.slice(0, 120),
    isPicoBrowser,
    hasWebXR,
    supportsImmersiveVR,
    supportsImmersiveAR,
    supportsHitTest,
    supportsAnchors,
    supportsHandTracking,
    hasWebGL2,
    isSoftwareWebGL,
    hasWebGPU,
    hasCameraAPI,
    hasMicrophoneAPI,
    recommendedPicoMode,
    limitations,
  };
}
