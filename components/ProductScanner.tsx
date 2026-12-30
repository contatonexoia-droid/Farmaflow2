import React, { useEffect, useId, useRef, useState } from 'react';
import { Html5Qrcode, Html5QrcodeSupportedFormats } from 'html5-qrcode';
import { X, Camera, Keyboard, AlertTriangle, ScanLine } from 'lucide-react';

const PHARMACY_SUPPORTED_FORMATS: Html5QrcodeSupportedFormats[] = [
    Html5QrcodeSupportedFormats.EAN_13,
    Html5QrcodeSupportedFormats.EAN_8,
    Html5QrcodeSupportedFormats.UPC_A,
    Html5QrcodeSupportedFormats.UPC_E,
    Html5QrcodeSupportedFormats.CODE_128,
    Html5QrcodeSupportedFormats.CODE_39,
    Html5QrcodeSupportedFormats.QR_CODE,
];

interface ProductScannerProps {
    onScan: (decodedText: string) => void;
    onClose: () => void;
    title?: string;
    description?: string;
    initialMode?: 'keyboard' | 'camera';
}

const ProductScanner: React.FC<ProductScannerProps> = ({ 
    onScan, 
    onClose,
    title = 'Entrada de Produto',
    description = 'Escolha como deseja ler o código de barras do produto.',
    initialMode = 'keyboard',
}) => {
    const rawId = useId();
    const readerElementId = `product-scanner-reader-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;

    const [mode, setMode] = useState<'keyboard' | 'camera'>(initialMode);
    const [barcodeInput, setBarcodeInput] = useState('');
    const [error, setError] = useState<string>('');
    const [isSecure, setIsSecure] = useState(true);
    const scannerRef = useRef<Html5Qrcode | null>(null);
    const inputRef = useRef<HTMLInputElement>(null);
    const isMountedRef = useRef(true);
    const startSeqRef = useRef(0);
    const hasCompletedScanRef = useRef(false);
    const onScanRef = useRef(onScan);
    onScanRef.current = onScan;
    const onCloseRef = useRef(onClose);
    onCloseRef.current = onClose;

    useEffect(() => {
        isMountedRef.current = true;
        return () => {
            isMountedRef.current = false;
        };
    }, []);

    // Focus input automatically in keyboard mode
    useEffect(() => {
        if (mode === 'keyboard') {
            const timeoutId = setTimeout(() => {
                inputRef.current?.focus();
            }, 100);
            return () => clearTimeout(timeoutId);
        }
    }, [mode]);

    // Check secure context
    useEffect(() => {
        if (window.isSecureContext === false) {
            setIsSecure(false);
        }
    }, []);

    const stopCamera = async () => {
        startSeqRef.current += 1;
        const scanner = scannerRef.current;
        if (scanner) {
            scannerRef.current = null;
            try {
                if (scanner.getState && scanner.getState() === 2) { // 2 = SCANNING
                    await scanner.stop();
                } else if (scanner.isScanning) {
                    await scanner.stop();
                }
            } catch (err) {
                console.error("Failed to stop camera", err);
            }
            try {
                scanner.clear();
            } catch {
                // ignore clear errors if DOM already unmounted
            }
        }
    };

    const handleSafeClose = () => {
        void stopCamera().finally(() => {
            onCloseRef.current();
        });
    };

    // Permite fechar o modal com Escape encerrando a câmera
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                handleSafeClose();
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, []);

    const startCamera = async () => {
        const attemptSeq = ++startSeqRef.current;
        hasCompletedScanRef.current = false;
        setError('');

        if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
            setError('Nenhuma câmera disponível neste dispositivo ou navegador. Use o leitor USB ou digite o código.');
            return;
        }
        
        // Permission check
        try {
            if (navigator.permissions && navigator.permissions.query) {
                const permission = await navigator.permissions.query({ name: 'camera' as any });
                if (!isMountedRef.current || startSeqRef.current !== attemptSeq) return;
                if (permission.state === 'denied') {
                    setError('Permissão de câmera negada. Libere a câmera no navegador ou use o leitor USB / digitação manual.');
                    return;
                }
            }
        } catch {
            // Some browsers don't support camera permission query
        }

        try {
            // Aguardar render do container no DOM
            await new Promise(resolve => setTimeout(resolve, 80));
            if (!isMountedRef.current || startSeqRef.current !== attemptSeq) return;

            const container = document.getElementById(readerElementId);
            if (!container) return;

            const scanner = new Html5Qrcode(readerElementId, {
                formatsToSupport: PHARMACY_SUPPORTED_FORMATS,
                verbose: false,
            });
            scannerRef.current = scanner;

            const config = {
                fps: 10,
                qrbox: { width: 260, height: 140 },
                aspectRatio: 1.0,
            };
            
            await scanner.start(
                { facingMode: "environment" },
                config,
                (decodedText) => {
                    if (hasCompletedScanRef.current) return;
                    const cleaned = String(decodedText || '')
                        .replace(/[\u0000-\u001F\u007F\u200B-\u200D\uFEFF]/g, '')
                        .trim();
                    if (!cleaned) return;
                    hasCompletedScanRef.current = true;
                    if (navigator.vibrate) {
                        try { navigator.vibrate(120); } catch { /* ignore */ }
                    }
                    void stopCamera().finally(() => {
                        onScanRef.current(cleaned);
                    });
                },
                () => {
                    // Ignore frame errors
                }
            );

            // Se o modal foi fechado ou trocado de modo enquanto a câmera ainda inicializava, encerra imediatamente
            if (!isMountedRef.current || startSeqRef.current !== attemptSeq) {
                try {
                    if (scanner.isScanning || (scanner.getState && scanner.getState() === 2)) {
                        await scanner.stop();
                    }
                    scanner.clear();
                } catch {
                    // ignore
                }
                if (scannerRef.current === scanner) {
                    scannerRef.current = null;
                }
            }
        } catch (err: any) {
            if (!isMountedRef.current || startSeqRef.current !== attemptSeq) return;
            console.error("Camera error:", err);
            const rawMsg = String(err?.name || err?.message || err || '').toLowerCase();
            if (rawMsg.includes('notallowed') || rawMsg.includes('permission') || rawMsg.includes('denied')) {
                setError('Permissão de câmera negada. Libere o acesso nas configurações do navegador ou use o leitor USB / digitação manual.');
            } else if (rawMsg.includes('notfound') || rawMsg.includes('overconstrained') || rawMsg.includes('device')) {
                setError('Nenhuma câmera encontrada neste equipamento. Use o leitor de código de barras USB ou digite o código.');
            } else {
                setError('Não foi possível acessar a câmera. Verifique se outra aba está usando a câmera ou utilize o leitor USB / digitação manual.');
            }
        }
    };

    useEffect(() => {
        if (mode === 'camera') {
            void startCamera();
        } else {
            void stopCamera();
        }

        return () => {
            void stopCamera();
        };
    }, [mode]);

    const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.key === 'Enter') {
            e.preventDefault();
            if (barcodeInput.trim()) {
                onScanRef.current(barcodeInput.trim());
                setBarcodeInput('');
            }
        }
    };

    return (
        <div
            className="fixed inset-0 z-[9999] bg-black/90 flex flex-col items-center justify-center p-4 backdrop-blur-sm animate-in fade-in"
            onClick={handleSafeClose}
        >
            <button 
                type="button"
                onClick={(e) => {
                    e.stopPropagation();
                    handleSafeClose();
                }}
                aria-label="Fechar leitor de código de barras"
                className="absolute top-4 right-4 sm:top-6 sm:right-6 p-3.5 sm:p-4 bg-white/15 hover:bg-white/25 rounded-full text-white transition-all backdrop-blur-md cursor-pointer"
            >
                <X size={24} />
            </button>
            <div
                className="w-full max-w-md bg-white rounded-[2rem] overflow-hidden shadow-2xl"
                onClick={(e) => e.stopPropagation()}
            >
                <div className="p-5 sm:p-6 text-center border-b border-gray-100 bg-gray-50">
                    <div className="w-14 h-14 sm:w-16 sm:h-16 bg-emerald-100 text-emerald-600 rounded-2xl flex items-center justify-center mx-auto mb-3 sm:mb-4 shadow-sm">
                        <ScanLine size={30} />
                    </div>
                    <h2 className="text-gray-900 text-lg sm:text-xl font-black mb-1">{title}</h2>
                    <p className="text-gray-500 text-xs sm:text-sm font-medium">{description}</p>
                </div>
                
                <div className="p-5 sm:p-6 space-y-5">
                    {/* Mode Selector */}
                    <div className="flex bg-gray-100 p-1.5 rounded-2xl">
                        <button
                            type="button"
                            onClick={() => setMode('keyboard')}
                            className={`flex-1 flex items-center justify-center gap-2 py-3 px-3 sm:px-4 rounded-xl font-bold text-[12.5px] sm:text-sm transition-all cursor-pointer ${
                                mode === 'keyboard' 
                                    ? 'bg-white text-gray-900 shadow-sm' 
                                    : 'text-gray-500 hover:text-gray-700'
                            }`}
                        >
                            <Keyboard size={18} />
                            Leitor USB / Digitar
                        </button>
                        <button
                            type="button"
                            onClick={() => setMode('camera')}
                            className={`flex-1 flex items-center justify-center gap-2 py-3 px-3 sm:px-4 rounded-xl font-bold text-[12.5px] sm:text-sm transition-all cursor-pointer ${
                                mode === 'camera' 
                                    ? 'bg-emerald-500 text-white shadow-sm shadow-emerald-500/20' 
                                    : 'text-gray-500 hover:text-gray-700'
                            }`}
                        >
                            <Camera size={18} />
                            Usar Câmera
                        </button>
                    </div>

                    {mode === 'keyboard' && (
                        <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                            <div className="bg-blue-50 border border-blue-100 rounded-2xl p-4 text-center">
                                <p className="text-sm font-bold text-blue-900">
                                    Pronto para ler!
                                </p>
                                <p className="text-xs font-medium text-blue-700 mt-1">
                                    Use o leitor físico ou digite o código de barras e aperte Enter.
                                </p>
                            </div>
                            <div className="relative">
                                <input
                                    ref={inputRef}
                                    type="text"
                                    value={barcodeInput}
                                    onChange={(e) => setBarcodeInput(e.target.value)}
                                    onKeyDown={handleInputKeyDown}
                                    placeholder="Ex: 7891010101010"
                                    className="w-full bg-gray-50 border-2 border-gray-200 focus:border-emerald-500 focus:ring-4 focus:ring-emerald-500/10 rounded-2xl px-4 py-4 text-center text-xl font-bold text-gray-900 tracking-widest transition-all outline-none"
                                    autoFocus
                                />
                            </div>
                            <button 
                                type="button"
                                onClick={() => {
                                    if (barcodeInput.trim()) {
                                        onScanRef.current(barcodeInput.trim());
                                        setBarcodeInput('');
                                    }
                                }}
                                disabled={!barcodeInput.trim()}
                                className="w-full bg-emerald-600 hover:bg-emerald-700 disabled:bg-gray-300 disabled:text-gray-500 text-white font-bold py-4 rounded-2xl shadow-md transition-all active:scale-[0.98] cursor-pointer"
                            >
                                Buscar Produto
                            </button>
                        </div>
                    )}

                    {mode === 'camera' && (
                        <div className="space-y-4 animate-in fade-in zoom-in-95 duration-200">
                            {!isSecure && (
                                <div className="bg-amber-50 border border-amber-200 text-amber-800 p-4 rounded-2xl text-xs font-bold flex items-start gap-3">
                                    <AlertTriangle size={16} className="shrink-0 mt-0.5 text-amber-600" />
                                    <div>
                                        Conexão não segura detectada. Navegadores exigem protocolo HTTPS para liberar o acesso à câmera.
                                    </div>
                                </div>
                            )}

                            {error ? (
                                <div className="bg-red-50 border border-red-200 text-red-700 p-5 rounded-2xl text-sm font-bold text-center space-y-3">
                                    <p>{error}</p>
                                    <div className="flex flex-wrap items-center justify-center gap-2">
                                        <button
                                            type="button"
                                            onClick={() => void startCamera()}
                                            className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white rounded-xl text-xs font-bold transition-all cursor-pointer shadow-sm"
                                        >
                                            Tentar Novamente
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => setMode('keyboard')}
                                            className="px-4 py-2 bg-white hover:bg-gray-100 text-gray-800 border border-gray-200 rounded-xl text-xs font-bold transition-all cursor-pointer"
                                        >
                                            Usar Leitor USB / Digitar
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    <div className="bg-black rounded-2xl overflow-hidden relative shadow-inner aspect-square flex items-center justify-center">
                                        <div id={readerElementId} className="w-full h-full object-cover"></div>
                                    </div>
                                    <p className="text-[11px] text-center text-gray-500 font-medium">
                                        Posicione o código de barras (EAN-13, EAN-8, UPC, Code 128/39) na área central.
                                    </p>
                                </div>
                            )}
                        </div>
                    )}
                </div>
            </div>
        </div>
    );
};

export default ProductScanner;
