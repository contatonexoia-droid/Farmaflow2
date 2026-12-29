/**
 * Otimizador leve de fotos da câmera/galeria para a Central de Chat.
 *
 * Objetivos:
 * - Preservar nitidez para rótulos e etiquetas de preço de gôndola (máx. 1600px, JPEG 0.82).
 * - Preservar orientação EXIF (retrato/paisagem) via createImageBitmap({ imageOrientation: 'from-image' })
 *   com fallback seguro para <img> + <canvas>.
 * - Renomear nomes genéricos de câmera (ex.: "image.jpg") para "foto_loja_YYYYMMDD_HHmmss.jpg".
 * - Fallback transparente para o arquivo original se já for JPEG leve (<= 500 KB) ou se a conversão falhar.
 */

export interface OptimizedChatPhotoResult {
  file: File;
  dataUrl: string;
  compressed: boolean;
  originalSize: number;
  finalSize: number;
  width?: number;
  height?: number;
}

export interface OptimizeChatPhotoOptions {
  maxDimension?: number;
  quality?: number;
  skipIfSmallerBytes?: number;
  preferStorePhotoName?: boolean;
}

const DEFAULT_MAX_DIMENSION = 1600;
const DEFAULT_JPEG_QUALITY = 0.82;
const DEFAULT_SKIP_BYTES = 500 * 1024; // 500 KB

const GENERIC_CAMERA_NAME_PATTERNS = [
  /^image(\.\w+)?$/i,
  /^img(\.\w+)?$/i,
  /^photo(\.\w+)?$/i,
  /^picture(\.\w+)?$/i,
  /^capture(\.\w+)?$/i,
  /^camera(\.\w+)?$/i,
  /^blob(\.\w+)?$/i,
  /^file(\.\w+)?$/i,
];

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

export function generateCameraPhotoFilename(rawName?: string, forceJpegExtension = true): string {
  const trimmed = String(rawName || '').trim();
  const isGeneric =
    !trimmed ||
    GENERIC_CAMERA_NAME_PATTERNS.some((pattern) => pattern.test(trimmed));

  if (isGeneric) {
    const now = new Date();
    const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}_${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
    return `foto_loja_${stamp}.jpg`;
  }

  if (!forceJpegExtension) {
    return trimmed;
  }

  const base = trimmed.replace(/\.[^/.]+$/, '');
  return `${base || 'foto_loja'}.jpg`;
}

function isJpegFile(file: File): boolean {
  const mime = String(file.type || '').toLowerCase();
  if (mime === 'image/jpeg' || mime === 'image/jpg') return true;
  return /\.jpe?g$/i.test(String(file.name || ''));
}

export function readFileAsDataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.length > 0) {
        resolve(reader.result);
      } else {
        reject(new Error('Não foi possível ler os dados da imagem.'));
      }
    };
    reader.onerror = () => {
      reject(new Error('Falha ao ler o arquivo da foto.'));
    };
    reader.readAsDataURL(file);
  });
}

function canvasToJpegBlob(canvas: HTMLCanvasElement, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => {
    if (typeof canvas.toBlob === 'function') {
      canvas.toBlob(
        (blob) => resolve(blob),
        'image/jpeg',
        quality
      );
      return;
    }

    try {
      const dataUrl = canvas.toDataURL('image/jpeg', quality);
      const commaIdx = dataUrl.indexOf(',');
      if (commaIdx === -1) {
        resolve(null);
        return;
      }
      const binary = atob(dataUrl.slice(commaIdx + 1));
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) {
        bytes[i] = binary.charCodeAt(i);
      }
      resolve(new Blob([bytes], { type: 'image/jpeg' }));
    } catch {
      resolve(null);
    }
  });
}

async function decodeImageForCanvas(
  file: File
): Promise<{
  source: CanvasImageSource;
  width: number;
  height: number;
  cleanup: () => void;
}> {
  // 1) Tenta createImageBitmap com imageOrientation: 'from-image' (corrige EXIF retrato/paisagem)
  if (typeof window !== 'undefined' && typeof window.createImageBitmap === 'function') {
    try {
      const bitmap = await window.createImageBitmap(file, {
        imageOrientation: 'from-image',
      });
      if (bitmap.width > 0 && bitmap.height > 0) {
        return {
          source: bitmap,
          width: bitmap.width,
          height: bitmap.height,
          cleanup: () => {
            try {
              bitmap.close();
            } catch {
              // ignore
            }
          },
        };
      }
      bitmap.close();
    } catch {
      // Alguns navegadores antigos rejeitam o objeto de opções; tenta sem opções antes de ir para <img>
      try {
        const bitmap = await window.createImageBitmap(file);
        if (bitmap.width > 0 && bitmap.height > 0) {
          return {
            source: bitmap,
            width: bitmap.width,
            height: bitmap.height,
            cleanup: () => {
              try {
                bitmap.close();
              } catch {
                // ignore
              }
            },
          };
        }
        bitmap.close();
      } catch {
        // Fallback para HTMLImageElement abaixo
      }
    }
  }

  // 2) Fallback seguro via <img> + URL.createObjectURL (navegadores modernos aplicam EXIF por padrão no <img>)
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const imageEl = new Image();
      imageEl.onload = () => resolve(imageEl);
      imageEl.onerror = () => reject(new Error('Formato de imagem não suportado pelo navegador.'));
      imageEl.src = objectUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    if (!width || !height) {
      URL.revokeObjectURL(objectUrl);
      throw new Error('Dimensões inválidas na imagem capturada.');
    }

    return {
      source: img,
      width,
      height,
      cleanup: () => {
        try {
          URL.revokeObjectURL(objectUrl);
        } catch {
          // ignore
        }
      },
    };
  } catch (err) {
    try {
      URL.revokeObjectURL(objectUrl);
    } catch {
      // ignore
    }
    throw err;
  }
}

function buildNamedFile(blob: Blob, fileName: string, mimeType: string, lastModified: number): File {
  try {
    return new File([blob], fileName, {
      type: mimeType,
      lastModified,
    });
  } catch {
    // Fallback defensivo caso o construtor File não esteja disponível em algum webview
    const fallback = blob as File;
    return fallback;
  }
}

export async function optimizeCameraPhotoForChat(
  file: File,
  options: OptimizeChatPhotoOptions = {}
): Promise<OptimizedChatPhotoResult> {
  if (!file || file.size === 0) {
    throw new Error('A foto selecionada está vazia ou não pôde ser lida.');
  }

  const maxDimension = options.maxDimension ?? DEFAULT_MAX_DIMENSION;
  const quality = options.quality ?? DEFAULT_JPEG_QUALITY;
  const skipIfSmallerBytes = options.skipIfSmallerBytes ?? DEFAULT_SKIP_BYTES;
  const preferStorePhotoName = options.preferStorePhotoName ?? true;

  const isAlreadyJpeg = isJpegFile(file);
  const originalFriendlyName = preferStorePhotoName
    ? generateCameraPhotoFilename(file.name, false)
    : file.name || generateCameraPhotoFilename('', false);

  // Fast-path: se já for JPEG leve (<= 500 KB), preserva original sem recompressão desnecessária
  if (isAlreadyJpeg && file.size <= skipIfSmallerBytes) {
    const dataUrl = await readFileAsDataUrl(file);
    const normalizedFile =
      originalFriendlyName !== file.name
        ? buildNamedFile(file, originalFriendlyName, file.type || 'image/jpeg', file.lastModified || Date.now())
        : file;
    return {
      file: normalizedFile,
      dataUrl,
      compressed: false,
      originalSize: file.size,
      finalSize: normalizedFile.size,
    };
  }

  let decoded: Awaited<ReturnType<typeof decodeImageForCanvas>> | null = null;
  try {
    decoded = await decodeImageForCanvas(file);
    const { source, width, height } = decoded;

    const longestSide = Math.max(width, height);
    const scale = longestSide > maxDimension ? maxDimension / longestSide : 1;
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = targetWidth;
    canvas.height = targetHeight;

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Contexto gráfico indisponível.');
    }

    // Fundo branco garante conversão limpa de PNG/WebP com transparência para JPEG
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(0, 0, targetWidth, targetHeight);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(source, 0, 0, targetWidth, targetHeight);

    const compressedBlob = await canvasToJpegBlob(canvas, quality);

    // Se a compressão falhou ou não trouxe benefício em um JPEG que já estava dentro do limite de resolução, mantém o original
    const shouldKeepOriginal =
      !compressedBlob ||
      compressedBlob.size === 0 ||
      (isAlreadyJpeg && scale === 1 && compressedBlob.size >= file.size);

    if (shouldKeepOriginal) {
      const originalDataUrl = await readFileAsDataUrl(file);
      const normalizedFile =
        originalFriendlyName !== file.name
          ? buildNamedFile(file, originalFriendlyName, file.type || 'image/jpeg', file.lastModified || Date.now())
          : file;
      return {
        file: normalizedFile,
        dataUrl: originalDataUrl,
        compressed: false,
        originalSize: file.size,
        finalSize: normalizedFile.size,
        width,
        height,
      };
    }

    const jpegFileName = generateCameraPhotoFilename(file.name, true);
    const optimizedFile = buildNamedFile(
      compressedBlob,
      jpegFileName,
      'image/jpeg',
      Date.now()
    );
    const dataUrl = await readFileAsDataUrl(compressedBlob);

    return {
      file: optimizedFile,
      dataUrl,
      compressed: true,
      originalSize: file.size,
      finalSize: optimizedFile.size,
      width: targetWidth,
      height: targetHeight,
    };
  } catch {
    // Fallback seguro: se a conversão Canvas falhar (ex.: formato incomum/HEIC no desktop), tenta ler o arquivo original sem quebrar o fluxo
    const fallbackDataUrl = await readFileAsDataUrl(file);
    const fallbackFile =
      originalFriendlyName !== file.name
        ? buildNamedFile(file, originalFriendlyName, file.type || 'image/jpeg', file.lastModified || Date.now())
        : file;

    return {
      file: fallbackFile,
      dataUrl: fallbackDataUrl,
      compressed: false,
      originalSize: file.size,
      finalSize: fallbackFile.size,
    };
  } finally {
    if (decoded) {
      decoded.cleanup();
    }
  }
}
