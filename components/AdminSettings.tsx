import React, { useState, useEffect, useRef, useCallback } from 'react';
import 'leaflet/dist/leaflet.css';
import { PharmacyConfig, AuthSession } from '../types';
import { UpsellCard } from './UpsellCard';
import { Tags, Zap, Upload, Palette, Phone, Building, Save, CheckCircle, Loader2, Type, MessageSquare, MessageCircle, AlertTriangle, FileText, MapPin, Mail, DollarSign, BellRing, PlayCircle, Volume2, Store, CreditCard, Truck, Bot, Sparkles, Building2, ShieldCheck, UserCheck, Scale, Clock, RefreshCw, Key, Copy, Check, History, ExternalLink, QrCode, Crosshair } from 'lucide-react';
import { ImageMigrationTool } from './ImageMigrationTool';
import { ControlledProductsMigrationTool } from './ControlledProductsMigrationTool';
import { SmartNumberInput } from './SmartNumberInput';
import { supabase } from '../services/supabase';
import { PaymentSettings } from './PaymentSettings';
import { DeliverySettings } from './DeliverySettings';
import { AiAgentSettings } from './AiAgentSettings';
import { TenantSelector } from './TenantSelector';
import { WelcomeSettings } from './WelcomeSettings';
import { StoreShareCard } from './StoreShareCard';
import { GoogleShoppingFeedCard } from './GoogleShoppingFeedCard';
import { StoreCounterMaterials } from './StoreCounterMaterials';
import {
  parseOperatingHoursFromText,
  buildOperatingHoursSummary,
  resolveTenantOperatingHours,
} from '../utils/operatingHours';
import { playTenantOrderAlert, unlockAudio } from '../utils/orderAlertAudio';
import {
  triggerInovafarmaSync,
  triggerInovafarmaConnectivityTest,
  triggerInovafarmaReconciliation,
  parseInovafarmaUrlAndRoute,
  resolveEffectiveInovafarmaCnpj,
  INOVAFARMA_DEFAULT_API_URL,
  INOVAFARMA_DEFAULT_ROUTE_ID,
  INOVAFARMA_HOMOLOGACAO_PRESET,
} from '../services/inovafarma';


export const formatCnpj = (value: string): string => {
  const digits = (value || '').replace(/\D/g, '').slice(0, 14);
  return digits
    .replace(/^(\d{2})(\d)/, '$1.$2')
    .replace(/^(\d{2})\.(\d{3})(\d)/, '$1.$2.$3')
    .replace(/\.(\d{3})(\d)/, '.$1/$2')
    .replace(/(\d{4})(\d)/, '$1-$2');
};

const parseFullAddress = (fullAddress?: string) => {
  let cep = "", street = "", number = "", complement = "", neighborhood = "", city = "", state = "";
  if (!fullAddress) {
    return { cep, street, number, complement, neighborhood, city, state };
  }

  // 1. Try to extract CEP
  const cepMatch = fullAddress.match(/(\d{5}-?\d{3})/);
  if (cepMatch) {
    cep = cepMatch[1];
    if (cep.length === 8) {
      cep = cep.slice(0, 5) + "-" + cep.slice(5);
    }
    fullAddress = fullAddress.replace(cepMatch[0], '').replace(/,\s*CEP:\s*/i, '').replace(/\|\s*CEP:\s*/i, '').replace(/-\s*CEP:\s*/i, '').replace(/,\s*$/, '').trim();
  }

  fullAddress = fullAddress.replace(/,\s*$/, '').replace(/-\s*$/, '').replace(/\|\s*$/, '').trim();

  // 2. Parse by splitting
  const mainParts = fullAddress.split(/\s+-\s+/);
  
  if (mainParts.length >= 2) {
    const streetPart = mainParts[0].trim();
    const commaIndex = streetPart.indexOf(',');
    if (commaIndex !== -1) {
      street = streetPart.slice(0, commaIndex).trim();
      const numComp = streetPart.slice(commaIndex + 1).trim();
      const compMatch = numComp.match(/\(([^)]+)\)/);
      if (compMatch) {
        complement = compMatch[1].trim();
        number = numComp.replace(/\([^)]+\)/, '').trim();
      } else {
        number = numComp;
      }
    } else {
      street = streetPart;
    }

    const remaining = mainParts.slice(1).join(' - ').trim();
    const remainingCommaParts = remaining.split(',');
    if (remainingCommaParts.length >= 2) {
      neighborhood = remainingCommaParts[0].trim();
      const cityStatePart = remainingCommaParts[1].trim();
      const stateMatch = cityStatePart.match(/-\s*([A-Za-z]{2})$/);
      if (stateMatch) {
        state = stateMatch[1].toUpperCase();
        city = cityStatePart.replace(/-\s*[A-Za-z]{2}$/, '').trim();
      } else {
        city = cityStatePart;
      }
    } else {
      const subParts = remaining.split(/\s*-\s*/);
      if (subParts.length === 2) {
        city = subParts[0].trim();
        state = subParts[1].trim().toUpperCase();
      } else if (subParts.length >= 3) {
        neighborhood = subParts[0].trim();
        city = subParts[1].trim();
        state = subParts[2].trim().toUpperCase();
      } else {
        neighborhood = remaining;
      }
    }
  } else {
    const commaParts = fullAddress.split(',');
    if (commaParts.length >= 4) {
      street = commaParts[0].trim();
      number = commaParts[1].trim();
      neighborhood = commaParts[2].trim();
      
      const cityStatePart = commaParts[3].trim();
      const sub = cityStatePart.split(/\s*-\s*/);
      if (sub.length >= 2) {
        city = sub[0].trim();
        state = sub[1].trim().toUpperCase();
      } else {
        city = cityStatePart;
      }
    } else if (commaParts.length === 3) {
      street = commaParts[0].trim();
      number = commaParts[1].trim();
      
      const cityStatePart = commaParts[2].trim();
      const sub = cityStatePart.split(/\s*-\s*/);
      if (sub.length >= 2) {
        city = sub[0].trim();
        state = sub[1].trim().toUpperCase();
      } else {
        city = cityStatePart;
      }
    } else if (commaParts.length === 2) {
      street = commaParts[0].trim();
      const sub = commaParts[1].split(/\s*-\s*/);
      if (sub.length >= 2) {
        city = sub[0].trim();
        state = sub[1].trim().toUpperCase();
      } else {
        number = commaParts[1].trim();
      }
    } else {
      street = fullAddress;
    }
  }

  // Limpeza de segurança: impedir que dígitos ou prefixo do CEP contaminem bairro, cidade ou UF
  if (/^\d{4,8}/.test(neighborhood.trim()) || neighborhood.toLowerCase().includes("cep")) neighborhood = "";
  if (/^\d{4,8}/.test(city.trim()) || city.toLowerCase().includes("cep")) city = "";
  if (/^\d{4,8}/.test(state.trim()) || state.toLowerCase().includes("cep")) state = "";

  return { cep, street, number, complement, neighborhood, city, state };
};

const isValidGeoCoordinatePair = (lat?: number | null, lng?: number | null): boolean => {
  return (
    typeof lat === 'number' &&
    typeof lng === 'number' &&
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    Math.abs(lat) <= 90 &&
    Math.abs(lng) <= 180 &&
    (lat !== 0 || lng !== 0)
  );
};

const extractCoordsFromTextOrMapUrl = (raw: string): { lat: number; lng: number } | null => {
  const text = String(raw || '').trim();
  if (!text) return null;

  const urlMatch =
    text.match(/[?&](?:q|query|ll|center)=(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/i) ||
    text.match(/@(-?\d{1,2}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)/) ||
    text.match(/!3d(-?\d{1,2}(?:\.\d+)?)!4d(-?\d{1,3}(?:\.\d+)?)/);
  if (urlMatch) {
    const lat = Number(urlMatch[1]);
    const lng = Number(urlMatch[2]);
    if (isValidGeoCoordinatePair(lat, lng)) return { lat, lng };
  }

  const pairMatch = text.match(/^\s*\(?(-?\d{1,2}(?:\.\d+)?)\s*[,;\s]\s*(-?\d{1,3}(?:\.\d+)?)\)?\s*$/);
  if (pairMatch) {
    const lat = Number(pairMatch[1]);
    const lng = Number(pairMatch[2]);
    if (isValidGeoCoordinatePair(lat, lng)) return { lat, lng };
  }

  return null;
};

interface StoreLocationMiniMapProps {
  latitude?: number;
  longitude?: number;
  recenterNonce: number;
  onSelectCoords: (lat: number, lng: number) => void;
}

const StoreLocationMiniMap: React.FC<StoreLocationMiniMapProps> = ({
  latitude,
  longitude,
  recenterNonce,
  onSelectCoords,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<any>(null);
  const markerRef = useRef<any>(null);
  const leafletRef = useRef<any>(null);
  const onSelectRef = useRef(onSelectCoords);
  onSelectRef.current = onSelectCoords;
  const lastDragCoordsRef = useRef<string>('');
  const [mapReady, setMapReady] = useState(false);

  const hasValidPin = isValidGeoCoordinatePair(latitude, longitude);

  const buildPinIcon = useCallback((L: any) => {
    return L.divIcon({
      className: 'store-pin-draggable-icon',
      html: `<div style="width:32px;height:32px;border-radius:9999px 9999px 9999px 0;transform:rotate(-45deg);background:#059669;border:3px solid #ffffff;box-shadow:0 6px 14px rgba(0,0,0,0.28);display:flex;align-items:center;justify-content:center;"><div style="width:10px;height:10px;border-radius:9999px;background:#ffffff;transform:rotate(45deg);"></div></div>`,
      iconSize: [32, 32],
      iconAnchor: [16, 32],
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    const initMap = async () => {
      if (!containerRef.current || mapRef.current) return;
      const leafletModule = await import('leaflet');
      if (cancelled || !containerRef.current) return;
      const L = leafletModule.default || leafletModule;
      leafletRef.current = L;

      const initialCenter: [number, number] = hasValidPin
        ? [latitude as number, longitude as number]
        : [-15.793889, -47.882778];
      const initialZoom = hasValidPin ? 17 : 4;

      const map = L.map(containerRef.current, {
        center: initialCenter,
        zoom: initialZoom,
        zoomControl: true,
        scrollWheelZoom: true,
      });

      L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
        attribution: '&copy; OpenStreetMap',
        maxZoom: 19,
      }).addTo(map);

      map.on('click', (evt: any) => {
        const clickedLat = Number(evt.latlng.lat.toFixed(6));
        const clickedLng = Number(evt.latlng.lng.toFixed(6));
        lastDragCoordsRef.current = `${clickedLat},${clickedLng}`;
        if (!markerRef.current) {
          const m = L.marker([clickedLat, clickedLng], {
            draggable: true,
            icon: buildPinIcon(L),
          }).addTo(map);
          m.on('dragend', () => {
            const p = m.getLatLng();
            const dLat = Number(p.lat.toFixed(6));
            const dLng = Number(p.lng.toFixed(6));
            lastDragCoordsRef.current = `${dLat},${dLng}`;
            onSelectRef.current(dLat, dLng);
          });
          markerRef.current = m;
        } else {
          markerRef.current.setLatLng([clickedLat, clickedLng]);
        }
        onSelectRef.current(clickedLat, clickedLng);
      });

      mapRef.current = map;
      setMapReady(true);
      setTimeout(() => {
        try {
          map.invalidateSize();
        } catch (_) {}
      }, 180);
    };

    void initMap();

    return () => {
      cancelled = true;
      if (mapRef.current) {
        try {
          mapRef.current.remove();
        } catch (_) {}
        mapRef.current = null;
        markerRef.current = null;
      }
    };
  }, [buildPinIcon]);

  useEffect(() => {
    const map = mapRef.current;
    const L = leafletRef.current;
    if (!mapReady || !map || !L) return;

    if (!hasValidPin) {
      if (markerRef.current) {
        try {
          markerRef.current.remove();
        } catch (_) {}
        markerRef.current = null;
      }
      return;
    }

    const lat = latitude as number;
    const lng = longitude as number;

    if (!markerRef.current) {
      const m = L.marker([lat, lng], {
        draggable: true,
        icon: buildPinIcon(L),
      }).addTo(map);
      m.on('dragend', () => {
        const p = m.getLatLng();
        const dLat = Number(p.lat.toFixed(6));
        const dLng = Number(p.lng.toFixed(6));
        lastDragCoordsRef.current = `${dLat},${dLng}`;
        onSelectRef.current(dLat, dLng);
      });
      markerRef.current = m;
    } else {
      markerRef.current.setLatLng([lat, lng]);
    }

    const key = `${lat},${lng}`;
    if (lastDragCoordsRef.current !== key) {
      map.setView([lat, lng], Math.max(map.getZoom(), 17), { animate: true });
    } else {
      lastDragCoordsRef.current = '';
    }
  }, [mapReady, hasValidPin, latitude, longitude, recenterNonce, buildPinIcon]);

  return (
    <div className="relative rounded-2xl overflow-hidden border border-gray-200 bg-slate-100">
      <div ref={containerRef} className="w-full h-[240px] z-0" />
      {!hasValidPin && (
        <div className="pointer-events-none absolute top-3 left-1/2 -translate-x-1/2 z-[400] bg-white/95 backdrop-blur-xs border border-amber-200 text-amber-900 px-3.5 py-1.5 rounded-full text-[11px] font-bold shadow-sm whitespace-nowrap">
          Busque pelo endereço acima ou clique no mapa para marcar a drogaria
        </div>
      )}
    </div>
  );
};

interface AdminSettingsProps {
  config: PharmacyConfig;
  onConfigUpdate: (config: PharmacyConfig) => void;
  networkTenants?: PharmacyConfig[];
  onSelectTenant?: (tenant: PharmacyConfig) => void;
  session?: AuthSession;
  isMatrixUser?: boolean;
}

export const AdminSettings: React.FC<AdminSettingsProps> = ({ 
  config, 
  onConfigUpdate,
  networkTenants = [],
  onSelectTenant,
  session,
  isMatrixUser
}) => {
  const userRole = (session?.role || "").toLowerCase().trim();
  const isRestrictedRole = [
    "operador", 
    "balconista", 
    "atendente", 
    "farmaceutico", 
    "caixa", 
    "vendedor", 
    "entregador", 
    "gerente"
  ].includes(userRole);

  const effectiveIsMatrixUser = isRestrictedRole ? false : (
    isMatrixUser ?? (
      session?.type === 'SUPER_ADMIN' || 
      userRole === 'matriz' || 
      userRole === 'admin_matriz' || 
      userRole === 'network_admin' || 
      userRole === 'master' || 
      (config?.isNetworkMaster && (userRole === 'owner' || userRole === 'admin' || !userRole))
    )
  );

  const canSwitchStore = effectiveIsMatrixUser && networkTenants && networkTenants.length > 1 && !!onSelectTenant;

  const [activeTab, setActiveTab] = useState<'geral' | 'materiais_balcao' | 'pagamentos' | 'entrega' | 'atendimento' | 'agente_ia'>('geral');
  const resolveStoreErpType = (store?: Partial<PharmacyConfig> | null): string => {
    if (!store) return '';
    return String(
      store.erpType ??
      store.erp_type ??
      store.integration_type ??
      store.integrationType ??
      store.smartBanners?._erpCredentials?.erp_type ??
      store.smartBanners?._erpCredentials?.erpType ??
      ''
    ).trim();
  };

  const [formData, setFormData] = useState<PharmacyConfig>(() => {
    const initialErp = resolveStoreErpType(config);
    return {
      ...config,
      erpType: initialErp,
      erp_type: initialErp,
      integration_type: initialErp,
    };
  });

  useEffect(() => {
    setFormData((prev) => ({
      ...prev,
      store_type: config.store_type ?? prev.store_type,
      storeType: config.storeType ?? prev.storeType,
      isAiAgentEnabled: config.isAiAgentEnabled,
      aiAgentConfig: config.aiAgentConfig,
      smartBanners: config.smartBanners ?? prev.smartBanners,
    }));
  }, [config.id, config.store_type, config.storeType, config.isAiAgentEnabled, config.aiAgentConfig]);

  const [showSaved, setShowSaved] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const activeErpType = String(
    formData.erpType ??
    formData.erp_type ??
    formData.integration_type ??
    formData.integrationType ??
    ''
  ).toLowerCase().trim();

  const isInovafarmaErp =
    activeErpType === 'inovafarma' || activeErpType.includes('inovafarma');
  const isSiagoldErp =
    activeErpType === 'siagold' || activeErpType.includes('siagold');

  const getErpDisplayName = (erpCode: string): string => {
    if (!erpCode) return 'Agente Desktop / Webhook Padrão';
    if (erpCode === 'inovafarma' || erpCode.includes('inovafarma')) return 'Inovafarma - Portal PS';
    if (erpCode === 'siagold' || erpCode.includes('siagold')) return 'Siagold';
    if (erpCode === 'softpharma') return 'Softpharma';
    if (erpCode === 'trier') return 'Trier Sistemas';
    if (erpCode === 'linx') return 'Linx / Big';
    if (erpCode === 'hos') return 'HOS Sistemas';
    if (erpCode === 'custom' || erpCode === 'outros') return 'Webhook Padrão / Agente Desktop';
    return erpCode.toUpperCase();
  };

  const [addressData, setAddressData] = useState({
    cep: "",
    street: "",
    number: "",
    complement: "",
    neighborhood: "",
    city: "",
    state: ""
  });
  const [isFetchingCep, setIsFetchingCep] = useState(false);
  const [cepError, setCepError] = useState("");
  const [latInput, setLatInput] = useState<string>(() =>
    isValidGeoCoordinatePair(config.latitude, config.longitude) ? String(config.latitude) : ""
  );
  const [lngInput, setLngInput] = useState<string>(() =>
    isValidGeoCoordinatePair(config.latitude, config.longitude) ? String(config.longitude) : ""
  );
  const [isGeocodingStorePin, setIsGeocodingStorePin] = useState(false);
  const [storePinFeedback, setStorePinFeedback] = useState<{
    type: 'success' | 'warning' | 'error';
    message: string;
  } | null>(null);
  const [pinRecenterNonce, setPinRecenterNonce] = useState(0);

  const [isUploadingAudio, setIsUploadingAudio] = useState(false);
  const [isUploadingLogo, setIsUploadingLogo] = useState(false);
  const [uploadProgress, setUploadProgress] = useState(0);

  // Estados da Integração Inovafarma (Portal PS)
  const [isSyncingInovafarma, setIsSyncingInovafarma] = useState(false);
  const [inovafarmaSyncProgressText, setInovafarmaSyncProgressText] = useState<string>('');
  const [inovafarmaFeedback, setInovafarmaFeedback] = useState<{
    type: 'success' | 'error';
    message: string;
    details?: string;
    stats?: { totalFetched: number; insertedCount: number; updatedCount: number; skippedCount: number };
  } | null>(null);
  const [integrationLogs, setIntegrationLogs] = useState<any[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);

  const handleCopyText = (text: string, fieldKey: string) => {
    if (!text) return;
    navigator.clipboard.writeText(text);
    setCopiedField(fieldKey);
    setTimeout(() => setCopiedField(null), 2500);
  };

  const fetchTenantIntegrationLogs = async (tenantId: string) => {
    if (!tenantId) return;
    setIsLoadingLogs(true);
    try {
      const res = await fetch(`/api/integration/logs/${tenantId}`);
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setIntegrationLogs(data.slice(0, 15));
        }
      }
    } catch (err) {
      console.error('Erro ao buscar logs de integração:', err);
    } finally {
      setIsLoadingLogs(false);
    }
  };

  useEffect(() => {
    if (config.id && activeTab === 'geral') {
      fetchTenantIntegrationLogs(config.id);
    }
  }, [config.id, activeTab]);

  const [inovafarmaSyncMode, setInovafarmaSyncMode] = useState<'full' | 'delta'>('full');
  const [inovafarmaDateInicial, setInovafarmaDateInicial] = useState<string>(() => {
    const d = new Date();
    d.setDate(d.getDate() - 7);
    return d.toISOString().slice(0, 10);
  });
  const [inovafarmaDateFinal, setInovafarmaDateFinal] = useState<string>(() => {
    return new Date().toISOString().slice(0, 10);
  });

  const [isTestingInovafarmaServer, setIsTestingInovafarmaServer] = useState(false);
  const [isReconcilingInovafarma, setIsReconcilingInovafarma] = useState(false);

  const handleApplyHomologacaoPreset = () => {
    setFormData((prev) => ({
      ...prev,
      erpType: 'inovafarma',
      erp_type: 'inovafarma',
      integration_type: 'inovafarma',
      erpUrl: INOVAFARMA_HOMOLOGACAO_PRESET.erp_base_url,
      erpBaseUrl: INOVAFARMA_HOMOLOGACAO_PRESET.erp_base_url,
      erp_base_url: INOVAFARMA_HOMOLOGACAO_PRESET.erp_base_url,
      erpRouteId: INOVAFARMA_HOMOLOGACAO_PRESET.erp_route_id,
      erp_route_id: INOVAFARMA_HOMOLOGACAO_PRESET.erp_route_id,
      erpCnpj: formatCnpj(INOVAFARMA_HOMOLOGACAO_PRESET.erp_cnpj),
      erp_cnpj: formatCnpj(INOVAFARMA_HOMOLOGACAO_PRESET.erp_cnpj),
      erp_login: INOVAFARMA_HOMOLOGACAO_PRESET.erp_login,
      erpApiLogin: INOVAFARMA_HOMOLOGACAO_PRESET.erp_login,
      erp_api_login: INOVAFARMA_HOMOLOGACAO_PRESET.erp_login,
      erp_password: INOVAFARMA_HOMOLOGACAO_PRESET.erp_password,
      erpApiPassword: INOVAFARMA_HOMOLOGACAO_PRESET.erp_password,
      erp_api_password: INOVAFARMA_HOMOLOGACAO_PRESET.erp_password,
    }));
    setInovafarmaFeedback({
      type: 'success',
      message: 'Credenciais oficiais de Homologação Inovafarma preenchidas!',
      details: `Base URL: ${INOVAFARMA_HOMOLOGACAO_PRESET.erp_base_url} | Rota: ${INOVAFARMA_HOMOLOGACAO_PRESET.erp_route_id} | CNPJ: ${INOVAFARMA_HOMOLOGACAO_PRESET.erp_cnpj} | Login: ${INOVAFARMA_HOMOLOGACAO_PRESET.erp_login}`,
    });
  };

  const handleTestInovafarmaConnectivity = async () => {
    if (!config.id) return;
    setIsTestingInovafarmaServer(true);
    setInovafarmaFeedback(null);

    try {
      const urlToUse = (
        formData.erpBaseUrl ||
        formData.erp_base_url ||
        formData.erpUrl ||
        config.erpBaseUrl ||
        config.erpUrl ||
        INOVAFARMA_DEFAULT_API_URL
      ).trim();
      const routeIdToUse = (
        formData.erpRouteId ||
        formData.erp_route_id ||
        config.erpRouteId ||
        config.erp_route_id ||
        INOVAFARMA_DEFAULT_ROUTE_ID
      ).trim();
      const parsedRoute = parseInovafarmaUrlAndRoute(urlToUse, routeIdToUse);
      const cnpjToUse = resolveEffectiveInovafarmaCnpj(
        formData.erpCnpj ||
          formData.erp_cnpj ||
          config.erpCnpj ||
          formData.cnpj ||
          config.cnpj ||
          '',
        parsedRoute.slug,
      );
      const loginToUse = (
        formData.erp_login ||
        formData.erpApiLogin ||
        formData.erp_api_login ||
        config.erp_login ||
        config.erpApiLogin ||
        ''
      ).trim();
      const passwordToUse = (
        formData.erp_password ||
        formData.erpApiPassword ||
        formData.erp_api_password ||
        ''
      ).trim();
      const apiKeyToUse = (
        formData.erpApiKey ||
        formData.erp_api_key ||
        config.erpApiKey ||
        config.erp_api_key ||
        ''
      ).trim();

      const res = await triggerInovafarmaConnectivityTest({
        tenantId: config.id,
        erpUrl: parsedRoute.origin,
        erpRouteId: parsedRoute.slug,
        cnpj: cnpjToUse,
        apiLogin: loginToUse || undefined,
        apiPassword: passwordToUse || undefined,
        apiKey: apiKeyToUse || undefined,
      });

      setFormData((prev) => ({
        ...prev,
        erpBaseUrl: parsedRoute.origin,
        erp_base_url: parsedRoute.origin,
        erpUrl: parsedRoute.origin,
        erpRouteId: parsedRoute.slug,
        erp_route_id: parsedRoute.slug,
        erpCnpj: res.cnpjSent || cnpjToUse,
        erp_cnpj: res.cnpjSent || cnpjToUse,
        ...(passwordToUse
          ? {
              erp_password: '',
              erpApiPassword: '',
              erp_api_password: '',
              hasErpApiPassword: true,
              has_erp_api_password: true,
            }
          : {}),
      }));

      setInovafarmaFeedback({
        type: 'success',
        message:
          res.message ||
          `Conectividade com o servidor Inovafarma (/server) validada com sucesso (HTTP ${res.httpStatus ?? res.status ?? 200})!`,
        details: `Status HTTP: ${res.httpStatus ?? res.status ?? 200} | Header cnpj enviado: ${res.cnpjSent || cnpjToUse} | Endpoint: ${res.endpointUsed}`,
      });
      await fetchTenantIntegrationLogs(config.id);
    } catch (err: any) {
      setInovafarmaFeedback({
        type: 'error',
        message: 'Falha no teste de conectividade (/server)',
        details: err?.message || 'Verifique a URL Base, Rota {integracao}, CNPJ, Login e Senha da API.',
      });
      await fetchTenantIntegrationLogs(config.id);
    } finally {
      setIsTestingInovafarmaServer(false);
    }
  };

  const handleReconcileInovafarmaOrders = async () => {
    if (!config.id) return;
    setIsReconcilingInovafarma(true);
    setInovafarmaFeedback(null);

    try {
      const res = await triggerInovafarmaReconciliation({ tenantId: config.id });
      const hasSendErrors = Array.isArray(res.sendErrors) && res.sendErrors.length > 0;
      const sentNow = Number(res.sentPendingCount ?? 0);
      const confirmedCount = Number(res.reconciledCount ?? 0);
      const cancelledCount = Number(res.eliminatedCount ?? res.cancelledInErpCount ?? 0);
      const divCount = Number(res.divergenceCount ?? res.divergentInvoicesCount ?? 0);

      setInovafarmaFeedback({
        type: hasSendErrors ? 'error' : 'success',
        message: hasSendErrors
          ? `Conciliação executada com alertas (${res.totalChecked} pedido(s) verificado(s)).`
          : `Conciliação concluída! ${res.totalChecked} pedido(s) verificado(s) via /vendaporid.`,
        details:
          res.details ||
          `Enviados agora (POST /Venda): ${sentNow} | Confirmados no PDV: ${confirmedCount} | Cancelados (VENDAELIMINADA): ${cancelledCount} | Divergência de Nota Fiscal: ${divCount}`,
      });
      if (Array.isArray(res.logs)) {
        setIntegrationLogs(res.logs.slice(0, 15));
      } else {
        await fetchTenantIntegrationLogs(config.id);
      }
    } catch (err: any) {
      setInovafarmaFeedback({
        type: 'error',
        message: 'Falha ao conciliar vendas no Inovafarma (/vendaporid)',
        details: String(err?.message || 'Erro ao consultar status dos pedidos enviados ao PDV.').slice(0, 2000),
      });
      await fetchTenantIntegrationLogs(config.id);
    } finally {
      setIsReconcilingInovafarma(false);
    }
  };

  const handleSyncInovafarmaNow = async () => {
    if (!config.id) return;
    setIsSyncingInovafarma(true);
    setInovafarmaSyncProgressText('Sincronizando... 0 produtos processados');
    setInovafarmaFeedback(null);

    let totalReceived = 0;
    let totalCreated = 0;
    let totalUpdated = 0;
    let totalSkipped = 0;

    try {
      const tokenToUse = (formData.integrationToken || config.integrationToken || '').trim();
      const urlToUse = (
        formData.erpBaseUrl ||
        formData.erp_base_url ||
        formData.erpUrl ||
        config.erpBaseUrl ||
        config.erpUrl ||
        INOVAFARMA_DEFAULT_API_URL
      ).trim();
      const routeIdToUse = (
        formData.erpRouteId ||
        formData.erp_route_id ||
        config.erpRouteId ||
        config.erp_route_id ||
        INOVAFARMA_DEFAULT_ROUTE_ID
      ).trim();
      const parsedRoute = parseInovafarmaUrlAndRoute(urlToUse, routeIdToUse);
      const cnpjToUse = resolveEffectiveInovafarmaCnpj(
        formData.erpCnpj ||
          formData.erp_cnpj ||
          config.erpCnpj ||
          formData.cnpj ||
          config.cnpj ||
          '',
        parsedRoute.slug,
      );
      const loginToUse = (
        formData.erp_login ||
        formData.erpApiLogin ||
        formData.erp_api_login ||
        config.erp_login ||
        config.erpApiLogin ||
        config.erp_api_login ||
        ''
      ).trim();
      const passwordToUse = (
        formData.erp_password ||
        formData.erpApiPassword ||
        formData.erp_api_password ||
        ''
      ).trim();
      const apiKeyToUse = (
        formData.erpApiKey ||
        formData.erp_api_key ||
        config.erpApiKey ||
        config.erp_api_key ||
        ''
      ).trim();

      let currentOffset = 1;
      let lastResult: any = null;
      const collectedAuditItems: Array<{ code: string; name: string; status: 'created' | 'updated' | 'skipped'; details: string }> = [];
      const MAX_BATCHES = 100;

      for (let batchIdx = 0; batchIdx < MAX_BATCHES; batchIdx++) {
        const result = await triggerInovafarmaSync({
          tenantId: config.id,
          erpUrl: parsedRoute.origin,
          erpRouteId: parsedRoute.slug,
          apiToken: tokenToUse,
          apiLogin: loginToUse || undefined,
          apiPassword: batchIdx === 0 && passwordToUse ? passwordToUse : undefined,
          apiKey: apiKeyToUse || undefined,
          cnpj: cnpjToUse,
          mode: inovafarmaSyncMode,
          inicial: inovafarmaSyncMode === 'delta' ? inovafarmaDateInicial : undefined,
          final: inovafarmaSyncMode === 'delta' ? inovafarmaDateFinal : undefined,
          offset: currentOffset,
          limit: 500,
          maxPages: 3,
          cumulativeReceived: totalReceived,
          cumulativeCreated: totalCreated,
          cumulativeUpdated: totalUpdated,
          cumulativeSkipped: totalSkipped,
          ignoreErpPrices: Boolean(formData.ignore_erp_prices),
        });

        lastResult = result;
        const batchReceived = result.receivedCount ?? result.totalFetched ?? 0;
        const batchCreated = result.createdCount ?? result.insertedCount ?? 0;
        const batchUpdated = result.updatedCount ?? 0;
        const batchSkipped = result.skippedCount ?? 0;

        totalReceived += batchReceived;
        totalCreated += batchCreated;
        totalUpdated += batchUpdated;
        totalSkipped += batchSkipped;

        if (Array.isArray((result as any).auditItems) && collectedAuditItems.length < 300) {
          for (const item of (result as any).auditItems) {
            if (collectedAuditItems.length >= 300) break;
            collectedAuditItems.push(item);
          }
        }

        const progressMsg = `Sincronizando... ${totalReceived} produtos processados`;
        setInovafarmaSyncProgressText(progressMsg);

        if (result.partial && result.nextOffset && result.nextOffset > currentOffset) {
          setInovafarmaFeedback({
            type: 'success',
            message: `${progressMsg} (Lote até offset ${result.nextOffset - 1})`,
            details: `Processando em lotes rápidos (< 20s) para evitar timeout HTTP 524 | Próximo offset: ${result.nextOffset} | Endpoint: ${result.endpointUsed}`,
            stats: {
              totalFetched: totalReceived,
              insertedCount: totalCreated,
              updatedCount: totalUpdated,
              skippedCount: totalSkipped,
            },
          });
          currentOffset = result.nextOffset;
        } else {
          break;
        }
      }

      if (lastResult) {
        if (totalCreated > 0 || totalUpdated > 0) {
          try {
            const historyRaw = localStorage.getItem('ff_import_history');
            const history = historyRaw ? JSON.parse(historyRaw) : [];
            const nowMs = Date.now();
            const summaryRow = {
              code: String(lastResult.cnpjSent || cnpjToUse || 'INOVAFARMA'),
              name: `Resumo da Carga (${inovafarmaSyncMode === 'delta' ? 'Delta /produtosalterados' : 'Catálogo /produtos'})`,
              status: (totalCreated > 0 ? 'created' : 'updated') as 'created' | 'updated',
              details: `Origem: API Inovafarma | Recebidos: ${totalReceived} | Novos cadastrados: ${totalCreated} | Atualizados: ${totalUpdated} | Sem alteração: ${totalSkipped}`,
            };
            const newSession = {
              id: Math.random().toString(36).substr(2, 9),
              tenantId: config.id,
              timestamp: nowMs,
              source: 'API Inovafarma',
              totalProcessed: totalReceived,
              newItems: totalCreated,
              updatedItems: totalUpdated,
              unchangedItems: totalSkipped,
              items: [summaryRow, ...collectedAuditItems],
            };
            const oneDayAgo = nowMs - 24 * 60 * 60 * 1000;
            const filteredHistory = [
              newSession,
              ...(Array.isArray(history)
                ? history.filter((h: any) => h.timestamp > oneDayAgo && !(h.tenantId === config.id && h.source === 'API Inovafarma' && nowMs - h.timestamp < 5 * 60 * 1000))
                : []),
            ].slice(0, 15);
            localStorage.setItem('ff_import_history', JSON.stringify(filteredHistory));
          } catch (storageErr) {
            console.warn('Aviso ao salvar sessão Inovafarma no localStorage:', storageErr);
          }
        }

        setFormData((prev) => ({
          ...prev,
          erpBaseUrl: parsedRoute.origin,
          erp_base_url: parsedRoute.origin,
          erpUrl: parsedRoute.origin,
          erpRouteId: parsedRoute.slug,
          erp_route_id: parsedRoute.slug,
          erpCnpj: lastResult.cnpjSent || cnpjToUse,
          erp_cnpj: lastResult.cnpjSent || cnpjToUse,
          ...(passwordToUse
            ? {
                erp_password: '',
                erpApiPassword: '',
                erp_api_password: '',
                hasErpApiPassword: true,
                has_erp_api_password: true,
              }
            : {}),
          ...(lastResult.lastProductSync
            ? {
                lastProductSync: lastResult.lastProductSync,
                last_product_sync: lastResult.lastProductSync,
              }
            : {}),
        }));

        const exactHttpStatus = lastResult.httpStatus ?? 200;
        const exactCnpjSent = lastResult.cnpjSent || cnpjToUse;

        setInovafarmaFeedback({
          type: 'success',
          message:
            totalReceived > 0
              ? `Sincronização com Inovafarma concluída com sucesso! ${totalReceived} produtos processados (${totalCreated} novos, ${totalUpdated} atualizados).`
              : lastResult.message ||
                `Sincronização com Inovafarma concluída (HTTP ${exactHttpStatus} | Header cnpj: ${exactCnpjSent})!`,
          details: `Status HTTP: ${exactHttpStatus} | Header cnpj enviado: ${exactCnpjSent} | Endpoint utilizado: ${lastResult.endpointUsed}${
            lastResult.lastProductSync ? ` | Watermark: ${lastResult.lastProductSync}` : ''
          }`,
          stats: {
            totalFetched: totalReceived,
            insertedCount: totalCreated,
            updatedCount: totalUpdated,
            skippedCount: totalSkipped,
          },
        });

        if (Array.isArray(lastResult.logs) && lastResult.logs.length > 0) {
          setIntegrationLogs(lastResult.logs.slice(0, 15));
        } else {
          await fetchTenantIntegrationLogs(config.id);
        }
      }
    } catch (err: any) {
      setInovafarmaFeedback({
        type: 'error',
        message: 'Falha ao sincronizar com Inovafarma (Portal PS)',
        details: `${err?.message || 'Verifique se o Login da API, a Senha da API, a Rota {integracao}, o CNPJ da farmácia e a URL da API estão configurados corretamente.'}${
          totalReceived > 0 ? ` (${totalReceived} produtos já haviam sido salvos antes da interrupção.)` : ''
        }`,
        ...(totalReceived > 0
          ? {
              stats: {
                totalFetched: totalReceived,
                insertedCount: totalCreated,
                updatedCount: totalUpdated,
                skippedCount: totalSkipped,
              },
            }
          : {}),
      });
      await fetchTenantIntegrationLogs(config.id);
    } finally {
      setIsSyncingInovafarma(false);
      setInovafarmaSyncProgressText('');
    }
  };



  const handleCepChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    let value = e.target.value.replace(/\D/g, "");
    if (value.length > 8) value = value.slice(0, 8);
    
    let formatted = value;
    if (value.length > 5) {
      formatted = value.slice(0, 5) + "-" + value.slice(5);
    }
    
    setAddressData(prev => ({ ...prev, cep: formatted }));
    
    if (value.length === 8) {
      setIsFetchingCep(true);
      setCepError("");
      try {
        const res = await fetch(`https://viacep.com.br/ws/${value}/json/`);
        const data = await res.json();
        
        if (data.erro) {
          setCepError("CEP não encontrado.");
        } else {
          // Assegura que bairro receba data.bairro, cidade receba data.localidade e uf receba data.uf, impedindo que inputs recebam o valor do CEP
          const newNeighborhood = typeof data.bairro === 'string' && data.bairro.trim() && !/^\d+$/.test(data.bairro.trim()) ? data.bairro.trim() : "";
          const newCity = typeof data.localidade === 'string' && data.localidade.trim() && !/^\d+$/.test(data.localidade.trim()) ? data.localidade.trim() : "";
          const newState = typeof data.uf === 'string' && data.uf.trim() && !/^\d+$/.test(data.uf.trim()) ? data.uf.trim().toUpperCase() : "";

          setAddressData(prev => ({
            ...prev,
            street: typeof data.logradouro === 'string' ? data.logradouro : prev.street,
            neighborhood: newNeighborhood || prev.neighborhood,
            city: newCity || prev.city,
            state: newState || prev.state
          }));
          setCepError("");
        }
      } catch (err) {
        setCepError("Erro ao buscar CEP.");
      } finally {
        setIsFetchingCep(false);
      }
    } else {
      setCepError("");
    }
  };

  useEffect(() => {
    const resolvedHours = resolveTenantOperatingHours(config);
    const resolvedErp = resolveStoreErpType(config);
    setInovafarmaFeedback(null);
    setFormData({
      ...config,
      erpType: resolvedErp,
      erp_type: resolvedErp,
      integration_type: resolvedErp,
      opening_time_weekdays: resolvedHours.weekdays.open,
      closing_time_weekdays: resolvedHours.weekdays.close,
      opening_time_saturdays: resolvedHours.saturday.open,
      closing_time_saturdays: resolvedHours.saturday.close,
      opening_time_sundays: resolvedHours.sunday.open,
      closing_time_sundays: resolvedHours.sunday.close,
      closed_on_sundays: resolvedHours.sunday.closed,
      is_24_hours: resolvedHours.is24Hours,
      whatsappAutoSendOrder: Boolean(config.whatsappAutoSendOrder ?? config.whatsapp_auto_send_order ?? true),
      whatsapp_auto_send_order: Boolean(config.whatsappAutoSendOrder ?? config.whatsapp_auto_send_order ?? true),
      orderNotificationWhatsapp: config.orderNotificationWhatsapp ?? config.order_notification_whatsapp ?? "",
      order_notification_whatsapp: config.orderNotificationWhatsapp ?? config.order_notification_whatsapp ?? "",
      latitude: isValidGeoCoordinatePair(config.latitude, config.longitude) ? config.latitude : undefined,
      longitude: isValidGeoCoordinatePair(config.latitude, config.longitude) ? config.longitude : undefined,
    });

    if (isValidGeoCoordinatePair(config.latitude, config.longitude)) {
      setLatInput(String(config.latitude));
      setLngInput(String(config.longitude));
    } else {
      setLatInput("");
      setLngInput("");
    }
    setStorePinFeedback(null);

    if (config.street || config.neighborhood || config.city || config.cep) {
      setAddressData({
        cep: config.cep || "",
        street: config.street || "",
        number: config.address_number || "",
        complement: config.complement || "",
        neighborhood: /^\d{4,8}/.test(config.neighborhood || "") ? "" : (config.neighborhood || ""),
        city: /^\d{4,8}/.test(config.city || "") ? "" : (config.city || ""),
        state: /^\d{4,8}/.test(config.state || "") ? "" : (config.state || "")
      });
    } else if (config.fullAddress) {
      const parsed = parseFullAddress(config.fullAddress);
      setAddressData(parsed);
    } else {
      setAddressData({
        cep: "",
        street: "",
        number: "",
        complement: "",
        neighborhood: "",
        city: "",
        state: ""
      });
    }
  }, [
    config.id,
    config.erpType,
    config.erp_type,
    config.integration_type,
    config.updatedAt,
    config.opening_time_weekdays,
    config.closing_time_weekdays,
    config.opening_time_sundays,
    config.closing_time_sundays,
    config.closed_on_sundays,
    config.is_24_hours,
    config.horario_funcionamento,
    config.whatsappAutoSendOrder,
    config.whatsapp_auto_send_order,
    config.orderNotificationWhatsapp,
    config.order_notification_whatsapp,
    config.latitude,
    config.longitude,
  ]);

  const persistStoreCoordinatesImmediately = useCallback(
    async (lat: number, lng: number, customSuffix?: string): Promise<boolean> => {
      if (!config?.id || !isValidGeoCoordinatePair(lat, lng)) return false;
      try {
        let token = "";
        try {
          const { data } = await supabase.auth.getSession();
          token = data?.session?.access_token || "";
        } catch (_) {}
        if (!token) token = session?.access_token || "";

        const doSave = async (bearer: string) =>
          fetch(`/api/v1/delivery-hub/branches/${encodeURIComponent(config.id)}/geocode`, {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
            },
            body: JSON.stringify({
              lat,
              lng,
              latitude: lat,
              longitude: lng,
              save: true,
              persist: true,
            }),
          });

        let res = await doSave(token);
        if (res.status === 401) {
          try {
            const { data } = await supabase.auth.refreshSession();
            const refreshed = data?.session?.access_token || "";
            if (refreshed && refreshed !== token) {
              res = await doSave(refreshed);
            }
          } catch (_) {}
        }

        const json = await res.json().catch(() => ({} as any));
        if (res.ok && (json?.ok === true || json?.success === true)) {
          setStorePinFeedback({
            type: "success",
            message: `Localização da loja salva no mapa (${lat.toFixed(6)}, ${lng.toFixed(6)}).${
              customSuffix ? ` ${customSuffix}` : ""
            }`,
          });
          return true;
        }
      } catch (_) {}
      return false;
    },
    [config?.id, session?.access_token]
  );

  const applyStoreCoordinates = useCallback(
    (
      lat: number,
      lng: number,
      recenter = false,
      feedbackMsg?: string,
      options?: { persistNow?: boolean; suffix?: string }
    ) => {
      const roundedLat = Number(lat.toFixed(6));
      const roundedLng = Number(lng.toFixed(6));
      setLatInput(String(roundedLat));
      setLngInput(String(roundedLng));
      setFormData((prev) => ({
        ...prev,
        latitude: roundedLat,
        longitude: roundedLng,
      }));
      if (recenter) {
        setPinRecenterNonce((n) => n + 1);
      }
      if (feedbackMsg) {
        setStorePinFeedback({ type: "success", message: feedbackMsg });
      }
      if (options?.persistNow) {
        void persistStoreCoordinatesImmediately(roundedLat, roundedLng, options.suffix);
      }
    },
    [persistStoreCoordinatesImmediately]
  );

  const handleCoordinateInputChange = (field: 'lat' | 'lng', rawVal: string) => {
    const extracted = extractCoordsFromTextOrMapUrl(rawVal);
    if (extracted) {
      applyStoreCoordinates(
        extracted.lat,
        extracted.lng,
        true,
        `Localização da loja salva no mapa (${extracted.lat.toFixed(6)}, ${extracted.lng.toFixed(6)}).`,
        { persistNow: true }
      );
      return;
    }

    const sanitized = rawVal.replace(',', '.');
    if (field === 'lat') {
      setLatInput(rawVal);
      const nextLat = Number(sanitized);
      const currentLng = Number(lngInput.replace(',', '.'));
      if (rawVal.trim() !== '' && isValidGeoCoordinatePair(nextLat, currentLng)) {
        setFormData((prev) => ({ ...prev, latitude: nextLat, longitude: currentLng }));
        setPinRecenterNonce((n) => n + 1);
        void persistStoreCoordinatesImmediately(Number(nextLat.toFixed(6)), Number(currentLng.toFixed(6)));
      }
    } else {
      setLngInput(rawVal);
      const currentLat = Number(latInput.replace(',', '.'));
      const nextLng = Number(sanitized);
      if (rawVal.trim() !== '' && isValidGeoCoordinatePair(currentLat, nextLng)) {
        setFormData((prev) => ({ ...prev, latitude: currentLat, longitude: nextLng }));
        setPinRecenterNonce((n) => n + 1);
        void persistStoreCoordinatesImmediately(Number(currentLat.toFixed(6)), Number(nextLng.toFixed(6)));
      }
    }
  };

  const handleGeocodeStorePin = async () => {
    const cleanStreet = addressData.street.trim();
    const cleanNumber = addressData.number.trim();
    const cleanNeighborhood = addressData.neighborhood.trim();
    const cleanCity = addressData.city.trim();
    const cleanState = addressData.state.trim();
    const cleanCepDigits = addressData.cep.replace(/\D/g, '');
    const cleanCep = addressData.cep.trim();

    if (!cleanCity && !cleanNeighborhood && cleanCepDigits.length < 8) {
      setStorePinFeedback({
        type: 'warning',
        message: 'Preencha pelo menos Cidade, Bairro ou CEP nos campos de endereço acima para localizar o pino automaticamente.',
      });
      return;
    }

    const composedAddress = [
      cleanStreet ? `${cleanStreet}${cleanNumber ? `, ${cleanNumber}` : ''}` : '',
      cleanNeighborhood,
      cleanCity ? `${cleanCity}${cleanState ? ` - ${cleanState}` : ''}` : '',
      cleanCep,
    ]
      .filter(Boolean)
      .join(', ');

    if (!composedAddress) {
      setStorePinFeedback({
        type: 'warning',
        message: 'Preencha o endereço da drogaria acima antes de buscar o pino no mapa.',
      });
      return;
    }

    setIsGeocodingStorePin(true);
    setStorePinFeedback(null);

    try {
      const resolveBearer = async (forceRefresh = false): Promise<string> => {
        try {
          if (forceRefresh) {
            const { data } = await supabase.auth.refreshSession();
            if (data?.session?.access_token) return data.session.access_token;
          } else {
            const { data } = await supabase.auth.getSession();
            if (data?.session?.access_token) return data.session.access_token;
          }
        } catch (_) {}
        return session?.access_token || '';
      };

      const doGeocodeRequest = async (bearer: string) =>
        fetch(`/api/v1/delivery-hub/branches/${encodeURIComponent(config.id)}/geocode`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
          },
          body: JSON.stringify({
            address: composedAddress,
            save: true,
            persist: true,
          }),
        });

      let token = await resolveBearer(false);
      let res = await doGeocodeRequest(token);
      if (res.status === 401) {
        const refreshed = await resolveBearer(true);
        if (refreshed && refreshed !== token) {
          res = await doGeocodeRequest(refreshed);
        }
      }

      const json = await res.json().catch(() => ({} as any));
      if (!res.ok || (json?.ok !== true && json?.success === false)) {
        throw new Error(
          json?.error || 'Não foi possível localizar o endereço. Confira Rua, Bairro, Cidade e CEP ou clique diretamente no mapa.'
        );
      }

      const foundLat = Number(json.lat ?? json.latitude);
      const foundLng = Number(json.lng ?? json.longitude);
      if (!isValidGeoCoordinatePair(foundLat, foundLng)) {
        throw new Error('O serviço não retornou coordenadas válidas. Clique diretamente no mapa para posicionar o pino.');
      }

      const sourceLabel = json?.source ? ` [${json.source}]` : '';
      const approxNotice = json?.approximate
        ? ' Posição aproximada pelo bairro/cidade — se necessário, arraste o pino até a porta exata da drogaria.'
        : ' Arraste o pino se quiser ajustar na porta exata da drogaria.';

      applyStoreCoordinates(
        foundLat,
        foundLng,
        true,
        `Localização da loja salva no mapa${sourceLabel} (${foundLat.toFixed(6)}, ${foundLng.toFixed(6)}).${approxNotice}`
      );
    } catch (err: any) {
      setStorePinFeedback({
        type: 'error',
        message: err?.message || 'Erro ao buscar localização pelo endereço cadastrado.',
      });
    } finally {
      setIsGeocodingStorePin(false);
    }
  };

  const formatPhone = (value: string) => {
    const numbers = value.replace(/\D/g, '').slice(0, 11);
    if (numbers.length <= 10) {
      return numbers.replace(/(\d{2})(\d{4})(\d{4})/, '($1) $2-$3').replace(/(\d{2})(\d{4})/, '($1) $2');
    }
    return numbers.replace(/(\d{2})(\d{5})(\d{4})/, '($1) $2-$3');
  };

  const handleLogoUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('image/')) {
      alert("Apenas arquivos de imagem são permitidos.");
      return;
    }

    if (file.size > 5 * 1024 * 1024) { 
      alert("A imagem é muito grande (Máx: 5MB). Por favor, escolha uma imagem menor.");
      return;
    }

    setIsUploadingLogo(true);
    try {
      const fileExt = file.name.split('.').pop() || 'png';
      const safeStoreId = (config.id || 'loja').replace(/[^a-zA-Z0-9_-]/g, '_');
      const filePath = `logos/${safeStoreId}_logo_${Date.now()}.${fileExt}`;

      const { data, error } = await supabase.storage
        .from('product-images')
        .upload(filePath, file, {
          contentType: file.type,
          upsert: true
        });

      if (error) {
        console.warn("Upload direto para Supabase Storage falhou, gerando data URL:", error.message);
        const reader = new FileReader();
        reader.onload = (re) => {
          const base64 = re.target?.result as string;
          setFormData(prev => ({ ...prev, logo: base64, logo_url: base64 }));
        };
        reader.readAsDataURL(file);
      } else {
        const { data: publicUrlData } = supabase.storage
          .from('product-images')
          .getPublicUrl(filePath);

        const publicUrl = publicUrlData.publicUrl;
        setFormData(prev => ({
          ...prev,
          logo: publicUrl,
          logo_url: publicUrl
        }));
      }
    } catch (err: any) {
      console.error("Erro no upload do logotipo:", err);
      const reader = new FileReader();
      reader.onload = (re) => setFormData(prev => ({ ...prev, logo: re.target?.result as string, logo_url: re.target?.result as string }));
      reader.readAsDataURL(file);
    } finally {
      setIsUploadingLogo(false);
    }
  };

  const handleAudioUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.type.startsWith('audio/')) {
        alert("Apenas arquivos de áudio (.mp3, .wav, .ogg) são permitidos.");
        return;
    }

    if (file.size > 2 * 1024 * 1024) {
        alert("O tamanho do áudio deve ser de no máximo 2MB.");
        return;
    }

    setIsUploadingAudio(true);
    setUploadProgress(10);
    try {
        const safeFileName = `${config.id}_custom_alert_${Date.now()}.${file.name.split('.').pop()}`;
        const { data, error } = await supabase.storage.from('product-images').upload(`sounds/${safeFileName}`, file, {
            contentType: file.type,
            upsert: true
        });

        if (error) throw error;
        
        setUploadProgress(80);

        const { data: publicUrlData } = supabase.storage.from('product-images').getPublicUrl(`sounds/${safeFileName}`);
        
        setFormData(prev => ({
            ...prev,
            notificationSound: publicUrlData.publicUrl
        }));
        
        setUploadProgress(100);
    } catch (err) {
        console.error("Erro ao subir audio:", err);
        alert("Erro ao enviar o áudio. Tente novamente.");
    } finally {
        setIsUploadingAudio(false);
        setUploadProgress(0);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    setShowSaved(false);

    const addr = addressData;
    let finalAddress = "";
    if (addr.street || addr.cep) {
      const streetNumComp = `${addr.street || ''}${addr.number ? ', ' + addr.number : ''}${addr.complement ? ' (' + addr.complement + ')' : ''}`.trim();
      const cityState = `${addr.city || ''}${addr.city && addr.state ? ' - ' + addr.state : (addr.state || '')}`.trim();
      
      if (streetNumComp) finalAddress += streetNumComp;
      if (addr.neighborhood) finalAddress += (finalAddress ? " - " : "") + addr.neighborhood;
      if (cityState) finalAddress += (finalAddress ? ", " : "") + cityState;
      if (addr.cep) finalAddress += (finalAddress ? " | CEP: " : "") + addr.cep;
    }

    const parsedLat = latInput.trim() !== '' ? Number(latInput.trim().replace(',', '.')) : formData.latitude;
    const parsedLng = lngInput.trim() !== '' ? Number(lngInput.trim().replace(',', '.')) : formData.longitude;
    const hasCoordsToSave = isValidGeoCoordinatePair(parsedLat, parsedLng);

    const updatedFormData: PharmacyConfig = {
      ...formData,
      fullAddress: finalAddress || formData.fullAddress,
      street: addr.street || "",
      address_number: addr.number || "",
      complement: addr.complement || "",
      neighborhood: addr.neighborhood || "",
      city: addr.city || "",
      state: addr.state || "",
      cep: addr.cep || "",
      logradouro: addr.street || "",
      numero: addr.number || "",
      complemento: addr.complement || "",
      bairro: addr.neighborhood || "",
      cidade: addr.city || "",
      uf: addr.state || "",
      ...(hasCoordsToSave ? { latitude: parsedLat, longitude: parsedLng } : {}),
      razao_social: formData.razao_social || formData.razaoSocial || "",
      razaoSocial: formData.razao_social || formData.razaoSocial || "",
      farmaceutico_responsavel: formData.farmaceutico_responsavel || formData.farmaceuticoResponsavel || "",
      farmaceuticoResponsavel: formData.farmaceutico_responsavel || formData.farmaceuticoResponsavel || "",
      crf: formData.crf || "",
      horario_funcionamento: formData.horario_funcionamento || formData.horarioFuncionamento || "",
      horarioFuncionamento: formData.horario_funcionamento || formData.horarioFuncionamento || "",
      opening_time_weekdays: formData.opening_time_weekdays || "07:00",
      closing_time_weekdays: formData.closing_time_weekdays || "23:00",
      opening_time_saturdays: formData.opening_time_saturdays || formData.opening_time_weekdays || "07:00",
      closing_time_saturdays: formData.closing_time_saturdays || formData.closing_time_weekdays || "23:00",
      opening_time_sundays: formData.opening_time_sundays || "07:00",
      closing_time_sundays: formData.closing_time_sundays || "21:00",
      closed_on_sundays: Boolean(formData.closed_on_sundays),
      is_24_hours: Boolean(formData.is_24_hours),
      telefone_contato: formData.telefone_contato || "",
      cnpj: formData.cnpj || "",
      logo: formData.logo_url || formData.logo || "",
      logo_url: formData.logo_url || formData.logo || "",
      logoUrl: formData.logo_url || formData.logo || "",
      ...(() => {
        const selectedErpType = (
          formData.erpType ??
          formData.erp_type ??
          formData.integration_type ??
          ""
        ).trim();
        const isSavingInovafarma =
          selectedErpType.toLowerCase() === "inovafarma" ||
          selectedErpType.toLowerCase().includes("inovafarma");
        const rawUrl = (
          formData.erpBaseUrl ??
          formData.erp_base_url ??
          formData.erpUrl ??
          ""
        ).trim();
        const rawRoute = (
          formData.erpRouteId ??
          formData.erp_route_id ??
          ""
        ).trim();
        const parsedErp = isSavingInovafarma
          ? parseInovafarmaUrlAndRoute(rawUrl, rawRoute)
          : { origin: rawUrl, routeId: rawRoute };
        const integrationCnpjRaw = (
          formData.erpCnpj ??
          formData.erp_cnpj ??
          formData.cnpj ??
          ""
        ).trim();
        return {
          erpType: selectedErpType,
          erp_type: selectedErpType,
          integration_type: selectedErpType,
          erpBaseUrl: parsedErp.origin,
          erp_base_url: parsedErp.origin,
          erpUrl: parsedErp.origin,
          erpRouteId: parsedErp.routeId,
          erp_route_id: parsedErp.routeId,
          erpCnpj: integrationCnpjRaw,
          erp_cnpj: integrationCnpjRaw,
        };
      })(),
      erpApiKey: (formData.erpApiKey ?? formData.erp_api_key ?? "").trim(),
      erp_api_key: (formData.erpApiKey ?? formData.erp_api_key ?? "").trim(),
      erp_login: (formData.erp_login ?? formData.erpApiLogin ?? formData.erp_api_login ?? "").trim(),
      erpApiLogin: (formData.erp_login ?? formData.erpApiLogin ?? formData.erp_api_login ?? "").trim(),
      erp_api_login: (formData.erp_login ?? formData.erpApiLogin ?? formData.erp_api_login ?? "").trim(),
      erp_password: (formData.erp_password ?? formData.erpApiPassword ?? formData.erp_api_password ?? "").trim(),
      erpApiPassword: (formData.erp_password ?? formData.erpApiPassword ?? formData.erp_api_password ?? "").trim(),
      erp_api_password: (formData.erp_password ?? formData.erpApiPassword ?? formData.erp_api_password ?? "").trim(),
      pecLoyaltyEnabled: Boolean(config.pecLoyaltyEnabled ?? config.pec_loyalty_enabled ?? false),
      pec_loyalty_enabled: Boolean(config.pecLoyaltyEnabled ?? config.pec_loyalty_enabled ?? false),
      pecLoyaltyName: config.pecLoyaltyName ?? config.pec_loyalty_name,
      pec_loyalty_name: config.pec_loyalty_name ?? config.pecLoyaltyName,
      pecLoyaltyNotice: config.pecLoyaltyNotice ?? config.pec_loyalty_notice,
      pec_loyalty_notice: config.pec_loyalty_notice ?? config.pecLoyaltyNotice,
      whatsappAutoSendOrder: Boolean(formData.whatsappAutoSendOrder ?? formData.whatsapp_auto_send_order ?? true),
      whatsapp_auto_send_order: Boolean(formData.whatsappAutoSendOrder ?? formData.whatsapp_auto_send_order ?? true),
      orderNotificationWhatsapp: String(formData.orderNotificationWhatsapp ?? formData.order_notification_whatsapp ?? "").trim(),
      order_notification_whatsapp: String(formData.orderNotificationWhatsapp ?? formData.order_notification_whatsapp ?? "").trim(),
    };

    try {
        if (hasCoordsToSave && parsedLat !== undefined && parsedLng !== undefined) {
          await persistStoreCoordinatesImmediately(
            Number(Number(parsedLat).toFixed(6)),
            Number(Number(parsedLng).toFixed(6))
          );
        }
        await onConfigUpdate(updatedFormData);
        const hasPassNow = Boolean(
          updatedFormData.erpApiPassword ||
            formData.hasErpApiPassword ||
            formData.has_erp_api_password,
        );
        // Limpa a senha em texto plano do estado após salvar no banco
        setFormData({
          ...updatedFormData,
          erp_password: "",
          erpApiPassword: "",
          erp_api_password: "",
          hasErpApiPassword: hasPassNow,
          has_erp_api_password: hasPassNow,
        });
        if (hasCoordsToSave && parsedLat !== undefined && parsedLng !== undefined) {
          setStorePinFeedback({
            type: "success",
            message: `Localização da loja salva no mapa (${Number(parsedLat).toFixed(6)}, ${Number(parsedLng).toFixed(6)}).`,
          });
        }
        setShowSaved(true);
        setTimeout(() => setShowSaved(false), 3000);
    } catch (e: any) {
        console.error("Erro ao salvar configurações:", e);
        const msg = e.message || e.error_description || 'Erro desconhecido ao salvar. Verifique sua conexão.';
        setErrorMsg(msg);
    } finally {
        setLoading(false);
    }
  };

  return (
    <div className="animate-in fade-in slide-in-from-bottom-4 duration-500 pb-10">
      <div className="bg-white p-10 md:p-14 rounded-[3.5rem] border border-gray-100 shadow-[0_20px_50px_rgba(0,0,0,0.02)]">
        
        {/* Header and Tabs */}
        <div className="mb-12">
          {canSwitchStore && (
            <div className="mb-6 p-4 bg-emerald-50/90 border border-emerald-200/80 rounded-2xl flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4 shadow-xs">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-xl bg-emerald-600 text-white flex items-center justify-center font-black shadow-xs shrink-0">
                  <Building2 size={20} />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-[11px] font-black uppercase text-emerald-800 tracking-wider">Unidade em Configuração:</span>
                    {config.isNetworkMaster && (
                      <span className="bg-purple-100 text-purple-700 text-[9px] font-black px-2 py-0.5 rounded-full uppercase">
                        Matriz
                      </span>
                    )}
                  </div>
                  <h4 className="text-sm font-extrabold text-gray-900">{config.name}</h4>
                </div>
              </div>
              <div className="w-full sm:w-72 shrink-0">
                <TenantSelector
                  tenants={networkTenants}
                  currentTenant={config}
                  onSelectTenant={onSelectTenant!}
                  isMatrixUser={effectiveIsMatrixUser}
                  userRole={session?.role}
                  networkName={networkTenants.find(t => t.isNetworkMaster)?.name || "Rede FarmaFlow"}
                  className="w-full"
                />
              </div>
            </div>
          )}

          <h2 className="text-3xl font-black text-gray-900 tracking-tight">Configurações da Drogaria</h2>
          <p className="text-gray-500 mt-2">Personalize a identidade visual, pagamentos online, atendimento e integrações de cada unidade.</p>
          <p className="text-xs text-gray-300 mt-1 font-mono">ID: {formData.id}</p>
          
          <div className="flex gap-4 mt-8 border-b border-gray-100 pb-4 overflow-x-auto whitespace-nowrap scrollbar-none">
            <button 
              onClick={() => setActiveTab('geral')}
              className={`flex items-center gap-2 px-6 py-3 rounded-2xl font-bold transition-all shrink-0 ${activeTab === 'geral' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}`}
            >
              <Store size={18} /> Geral e Visual
            </button>
            <button 
              onClick={() => setActiveTab('materiais_balcao')}
              className={`flex items-center gap-2 px-6 py-3 rounded-2xl font-bold transition-all shrink-0 ${activeTab === 'materiais_balcao' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}`}
            >
              <QrCode size={18} /> Materiais de Balcão e QR Codes
            </button>
            <button 
              onClick={() => setActiveTab('pagamentos')}
              className={`flex items-center gap-2 px-6 py-3 rounded-2xl font-bold transition-all shrink-0 ${activeTab === 'pagamentos' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}`}
            >
              <CreditCard size={18} /> Pagamentos Online
            </button>
            <button 
              onClick={() => setActiveTab('entrega')}
              className={`flex items-center gap-2 px-6 py-3 rounded-2xl font-bold transition-all shrink-0 ${activeTab === 'entrega' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}`}
            >
              <Truck size={18} /> Configurações de Entrega
            </button>
            <button 
              onClick={() => setActiveTab('atendimento')}
              className={`flex items-center gap-2 px-6 py-3 rounded-2xl font-bold transition-all shrink-0 ${activeTab === 'atendimento' ? 'bg-emerald-50 text-emerald-700' : 'text-gray-500 hover:bg-gray-50'}`}
            >
              <MessageSquare size={18} /> Atendimento (Etiquetas e Atalhos)
            </button>
            <button 
              onClick={() => setActiveTab('agente_ia')}
              className={`flex items-center gap-2 px-6 py-3 rounded-2xl font-bold transition-all shrink-0 ${
                activeTab === 'agente_ia' 
                  ? 'bg-purple-600 text-white shadow-md shadow-purple-600/20' 
                  : 'text-purple-700 bg-purple-50 hover:bg-purple-100 border border-purple-200'
              }`}
            >
              <Bot size={18} /> Agente de IA (Atendente)
              {config.isAiAgentEnabled && (
                <span className="text-[9px] font-black uppercase bg-purple-200 text-purple-900 px-2 py-0.5 rounded-full ml-1">
                  PRO
                </span>
              )}
            </button>
          </div>
        </div>

        {activeTab === 'geral' && (
          <div className="space-y-8 animate-in fade-in">
            <StoreShareCard tenant={formData} />
            <GoogleShoppingFeedCard tenant={formData} />
            <StoreCounterMaterials tenant={formData} />

            <form onSubmit={handleSubmit} className="space-y-10">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
              <div className="space-y-8">
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Building size={14} /> Nome da Drogaria
                </label>
                <input 
                  type="text"
                  className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                  value={formData.name}
                  onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                  placeholder="Ex: Drogaria Central"
                />
              </div>

              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Phone size={14} /> WhatsApp de Vendas
                </label>
                <div className="flex gap-3">
                  <div className="bg-gray-100 border-2 border-transparent px-6 py-4 rounded-2xl font-black text-gray-400 flex items-center">
                    +55
                  </div>
                  <input 
                    type="tel"
                    className="flex-1 bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                    value={formatPhone(formData.whatsapp)}
                    onChange={(e) => setFormData({ ...formData, whatsapp: e.target.value.replace(/\D/g, '').slice(0, 11) })}
                    placeholder="(00) 00000-0000"
                    maxLength={15}
                  />
                </div>
                <p className="text-[10px] text-gray-400 italic px-1">Insira o DDD + Número (ex: 11999998888). Limite de 11 dígitos.</p>
              </div>
            </div>

            <div className="space-y-8">
              <div className="space-y-3">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Upload size={14} /> Logotipo da Drogaria (WhatsApp & Redes Sociais)
                </label>
                <div className="flex flex-col sm:flex-row items-start sm:items-center gap-6">
                  <div className="w-24 h-24 bg-gray-50 rounded-[2rem] border-2 border-dashed border-gray-200 flex items-center justify-center overflow-hidden shrink-0 shadow-xs relative">
                    {isUploadingLogo ? (
                      <div className="flex flex-col items-center justify-center gap-1">
                        <Loader2 className="animate-spin text-emerald-600" size={24} />
                        <span className="text-[9px] font-bold text-gray-500">Enviando...</span>
                      </div>
                    ) : (formData.logo_url || formData.logo) ? (
                      <img 
                        src={formData.logo_url || formData.logo} 
                        className="w-full h-full object-contain p-2" 
                        alt="Preview" 
                        referrerPolicy="no-referrer"
                        onError={(e) => {
                          (e.target as HTMLImageElement).src = "https://farmaflow.online/preview-share.png";
                        }}
                      />
                    ) : (
                      <Upload className="text-gray-300" />
                    )}
                  </div>
                  <div className="flex-1 flex flex-col gap-2 w-full">
                    <div className="flex items-center gap-3">
                      <label className={`cursor-pointer bg-white border-2 border-gray-200 hover:border-emerald-600 text-gray-700 px-5 py-2.5 rounded-xl text-xs font-bold transition-all shadow-xs flex items-center gap-2 ${isUploadingLogo ? 'opacity-50 pointer-events-none' : ''}`}>
                        <Upload size={14} />
                        {isUploadingLogo ? "Enviando ao Supabase Storage..." : "Selecionar Arquivo de Logo"}
                        <input type="file" className="hidden" accept="image/*" onChange={handleLogoUpload} disabled={isUploadingLogo} />
                      </label>
                      {(formData.logo_url || formData.logo) && (
                        <button
                          type="button"
                          onClick={() => setFormData({ ...formData, logo: "", logo_url: "" })}
                          className="text-xs text-red-500 hover:text-red-700 font-bold px-2 py-1"
                        >
                          Remover
                        </button>
                      )}
                    </div>
                    <div className="mt-1">
                      <label className="text-[10px] font-black text-gray-400 uppercase tracking-wider block mb-1">
                        URL Pública do Logotipo (`logo_url`)
                      </label>
                      <input
                        type="url"
                        placeholder="https://...supabase.co/storage/v1/object/public/product-images/logos/... ou https://..."
                        value={formData.logo_url || formData.logo || ""}
                        onChange={(e) => setFormData({ ...formData, logo_url: e.target.value, logo: e.target.value })}
                        className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-medium text-gray-800 outline-none focus:border-emerald-500 transition-colors"
                      />
                      <p className="text-[10px] text-gray-400 mt-1">
                        Armazenado no bucket público do Supabase Storage para pré-visualização em links do WhatsApp e redes sociais. Fallback automático: <code>https://farmaflow.online/preview-share.png</code>.
                      </p>
                    </div>
                  </div>
                </div>
              </div>

              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Palette size={14} /> Paleta de Cores da Marca
                </label>
                <div className="grid grid-cols-3 gap-4">
                    <div className="flex flex-col gap-2 items-center bg-gray-50 p-3 rounded-2xl border border-gray-100">
                        <span className="text-[9px] font-black uppercase text-gray-400">Primária</span>
                        <input 
                            type="color"
                            className="w-10 h-10 rounded-xl border-none cursor-pointer p-0 bg-transparent overflow-hidden"
                            value={formData.primaryColor || '#059669'}
                            onChange={(e) => setFormData({ ...formData, primaryColor: e.target.value })}
                        />
                    </div>
                    <div className="flex flex-col gap-2 items-center bg-gray-50 p-3 rounded-2xl border border-gray-100">
                        <span className="text-[9px] font-black uppercase text-gray-400">Secundária</span>
                        <input 
                            type="color"
                            className="w-10 h-10 rounded-xl border-none cursor-pointer p-0 bg-transparent overflow-hidden"
                            value={formData.secondaryColor || '#047857'}
                            onChange={(e) => setFormData({ ...formData, secondaryColor: e.target.value })}
                        />
                    </div>
                    <div className="flex flex-col gap-2 items-center bg-gray-50 p-3 rounded-2xl border border-gray-100">
                        <span className="text-[9px] font-black uppercase text-gray-400">Destaque</span>
                        <input 
                            type="color"
                            className="w-10 h-10 rounded-xl border-none cursor-pointer p-0 bg-transparent overflow-hidden"
                            value={formData.accentColor || '#f59e0b'}
                            onChange={(e) => setFormData({ ...formData, accentColor: e.target.value })}
                        />
                    </div>
                    <div className="flex flex-col gap-2 items-center bg-gray-50 p-3 rounded-2xl border border-gray-100">
                        <span className="text-[9px] font-black uppercase text-gray-400">Banner Cupom</span>
                        <input 
                            type="color"
                            className="w-10 h-10 rounded-xl border-none cursor-pointer p-0 bg-transparent overflow-hidden"
                            value={formData.couponBannerColor || '#10b981'}
                            onChange={(e) => setFormData({ ...formData, couponBannerColor: e.target.value })}
                        />
                    </div>
                </div>
              </div>

              <div className="space-y-2 pt-4 border-t border-gray-50">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <DollarSign size={14} /> Valor Mínimo para Entrega
                </label>
                <div className="relative">
                  <span className="absolute left-6 top-1/2 -translate-y-1/2 text-gray-400 font-bold">R$</span>
                  <SmartNumberInput 
                    isFloat={true}
                    className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 pl-14 pr-6 outline-none transition-all font-bold text-black relative z-0"
                    value={formData.minimumOrderValue || 0}
                    onChangeValue={(val) => setFormData({ ...formData, minimumOrderValue: val || 0 })}
                    placeholder="0.00"
                  />
                </div>
                <p className="text-[10px] text-gray-400 italic px-1">Valor mínimo em produtos para permitir a finalização do pedido. Deixe 0 para desativar.</p>
              </div>
            </div>
          </div>

          <div className="border-t border-gray-50 pt-8">
             <div className="mb-6">
                 <h3 className="text-lg font-black text-gray-900">Dados Corporativos</h3>
                 <p className="text-sm text-gray-500">Informações que aparecerão nos documentos emitidos.</p>
             </div>
             <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
                <div className="space-y-2">
                    <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                      <FileText size={14} /> CNPJ
                    </label>
                    <input 
                      type="text"
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                      value={formData.cnpj || ''}
                      onChange={(e) => setFormData({ ...formData, cnpj: formatCnpj(e.target.value) })}
                      placeholder="00.000.000/0000-00"
                      maxLength={18}
                    />
                </div>
                <div className="space-y-2">
                    <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                      <Mail size={14} /> E-mail Corporativo
                    </label>
                    <input 
                      type="email"
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                      value={formData.corporateEmail || ''}
                      onChange={(e) => setFormData({ ...formData, corporateEmail: e.target.value })}
                      placeholder="contato@drogaria.com"
                    />
                </div>
                <div className="md:col-span-2 bg-gray-50/50 p-6 md:p-8 rounded-[2rem] border border-gray-100 space-y-6">
                    <h4 className="text-xs font-black uppercase text-gray-500 tracking-wider flex items-center gap-2">
                      <MapPin size={14} className="text-brand" /> Endereço da Drogaria
                    </h4>
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                      <div className="space-y-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                          CEP {isFetchingCep && <Loader2 size={12} className="inline animate-spin text-brand" />}
                        </label>
                        <input 
                          type="text" 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.cep} 
                          onChange={handleCepChange} 
                          placeholder="00000-000" 
                          maxLength={9}
                        />
                        {cepError && <span className="text-red-500 text-xs font-bold ml-2">{cepError}</span>}
                      </div>
                      <div className="space-y-2 md:col-span-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">Logradouro</label>
                        <input 
                          type="text" 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.street} 
                          onChange={e => setAddressData({...addressData, street: e.target.value})} 
                          placeholder="Rua / Avenida" 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">Número</label>
                        <input 
                          type="text" 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.number} 
                          onChange={e => setAddressData({...addressData, number: e.target.value})} 
                          placeholder="123" 
                        />
                      </div>
                      <div className="space-y-2 md:col-span-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">Complemento</label>
                        <input 
                          type="text" 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.complement} 
                          onChange={e => setAddressData({...addressData, complement: e.target.value})} 
                          placeholder="Sala 1, Loja 2 (Opcional)" 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">Bairro</label>
                        <input 
                          type="text" 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.neighborhood} 
                          onChange={e => setAddressData({...addressData, neighborhood: e.target.value})} 
                          placeholder="Centro" 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">Cidade</label>
                        <input 
                          type="text" 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.city} 
                          onChange={e => setAddressData({...addressData, city: e.target.value})} 
                          placeholder="São Paulo" 
                        />
                      </div>
                      <div className="space-y-2">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">UF</label>
                        <select 
                          className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black" 
                          value={addressData.state} 
                          onChange={e => setAddressData({...addressData, state: e.target.value})}
                        >
                          <option value="">Selecione UF</option>
                          <option value="AC">AC</option><option value="AL">AL</option><option value="AP">AP</option><option value="AM">AM</option>
                          <option value="BA">BA</option><option value="CE">CE</option><option value="DF">DF</option><option value="ES">ES</option>
                          <option value="GO">GO</option><option value="MA">MA</option><option value="MT">MT</option><option value="MS">MS</option>
                          <option value="MG">MG</option><option value="PA">PA</option><option value="PB">PB</option><option value="PR">PR</option>
                          <option value="PE">PE</option><option value="PI">PI</option><option value="RJ">RJ</option><option value="RN">RN</option>
                          <option value="RS">RS</option><option value="RO">RO</option><option value="RR">RR</option><option value="SC">SC</option>
                          <option value="SP">SP</option><option value="SE">SE</option><option value="TO">TO</option>
                        </select>
                      </div>
                    </div>

                    {/* Localização da Farmácia no Mapa (Pino de Saída) */}
                    <div className="pt-6 border-t border-gray-200/80 space-y-4">
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h5 className="text-xs font-black uppercase text-gray-800 tracking-wider flex items-center gap-1.5">
                              <Crosshair size={14} className="text-emerald-600" />
                              Localização da Farmácia no Mapa (Pino de Saída)
                            </h5>
                            {isValidGeoCoordinatePair(formData.latitude, formData.longitude) ? (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-black uppercase">
                                <CheckCircle size={11} /> Pino configurado
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-black uppercase">
                                Pino não definido
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-gray-500 font-medium">
                            Define o ponto de saída da loja no Mapa ao Vivo e no Roteirizador. Busque pelo endereço acima ou arraste o pino até a porta da drogaria.
                          </p>
                        </div>

                        <button
                          type="button"
                          disabled={isGeocodingStorePin}
                          onClick={() => void handleGeocodeStorePin()}
                          className="shrink-0 px-4 py-3 bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white rounded-2xl text-xs font-black uppercase tracking-wider flex items-center justify-center gap-2 shadow-sm transition-colors cursor-pointer"
                        >
                          {isGeocodingStorePin ? (
                            <Loader2 size={15} className="animate-spin" />
                          ) : (
                            <MapPin size={15} />
                          )}
                          {isGeocodingStorePin ? 'Localizando...' : 'Buscar pino pelo endereço cadastrado'}
                        </button>
                      </div>

                      {storePinFeedback && (
                        <div
                          className={`px-4 py-3 rounded-2xl text-xs font-bold flex items-start gap-2.5 ${
                            storePinFeedback.type === 'success'
                              ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                              : storePinFeedback.type === 'warning'
                              ? 'bg-amber-50 border border-amber-200 text-amber-900'
                              : 'bg-red-50 border border-red-200 text-red-700'
                          }`}
                        >
                          {storePinFeedback.type === 'success' ? (
                            <CheckCircle size={16} className="text-emerald-600 shrink-0 mt-0.5" />
                          ) : (
                            <AlertTriangle
                              size={16}
                              className={`shrink-0 mt-0.5 ${
                                storePinFeedback.type === 'warning' ? 'text-amber-600' : 'text-red-600'
                              }`}
                            />
                          )}
                          <span>{storePinFeedback.message}</span>
                        </div>
                      )}

                      <StoreLocationMiniMap
                        latitude={formData.latitude}
                        longitude={formData.longitude}
                        recenterNonce={pinRecenterNonce}
                        onSelectCoords={(newLat, newLng) =>
                          applyStoreCoordinates(
                            newLat,
                            newLng,
                            false,
                            `Localização da loja salva no mapa (${newLat.toFixed(6)}, ${newLng.toFixed(6)}).`,
                            { persistNow: true }
                          )
                        }
                      />

                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">
                            Latitude (ou cole link do Google Maps)
                          </label>
                          <input
                            type="text"
                            className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-3.5 px-5 outline-none transition-all font-bold text-black text-sm tabular-nums"
                            value={latInput}
                            onChange={(e) => handleCoordinateInputChange('lat', e.target.value)}
                            placeholder="-22.906800"
                          />
                        </div>
                        <div className="space-y-1.5">
                          <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">
                            Longitude
                          </label>
                          <input
                            type="text"
                            className="w-full bg-white border-2 border-transparent focus:border-brand rounded-2xl py-3.5 px-5 outline-none transition-all font-bold text-black text-sm tabular-nums"
                            value={lngInput}
                            onChange={(e) => handleCoordinateInputChange('lng', e.target.value)}
                            placeholder="-43.172900"
                          />
                        </div>
                      </div>
                      <p className="text-[11px] text-gray-500 font-medium">
                        Dica: você pode arrastar o pino verde no mapa, clicar em qualquer ponto do mapa ou colar um link do Google Maps / par de coordenadas no campo Latitude.
                      </p>
                    </div>
                </div>
             </div>
          </div>

          {/* Seção de Dados Regulatórios e Farmacêuticos (Anvisa RDC 44/2009) */}
          <div className="border-t border-gray-50 pt-8">
            <div className="mb-6">
              <div className="flex items-center gap-2">
                <ShieldCheck size={20} className="text-emerald-600" />
                <h3 className="text-lg font-black text-gray-900">Dados Regulatórios e Farmacêuticos (Anvisa)</h3>
              </div>
              <p className="text-sm text-gray-500 mt-1">
                Informações legais exigidas pela RDC 44/2009 que serão exibidas no rodapé da sua loja online.
              </p>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
              {/* 1. Razão Social */}
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Building size={14} /> Razão Social
                </label>
                <input
                  type="text"
                  className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                  value={formData.razao_social || formData.razaoSocial || ''}
                  onChange={(e) => setFormData({ ...formData, razao_social: e.target.value, razaoSocial: e.target.value })}
                  placeholder="Ex: Drogaria Trevo Ltda"
                />
              </div>

              {/* 2. CNPJ */}
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <FileText size={14} /> CNPJ
                </label>
                <input
                  type="text"
                  className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                  value={formData.cnpj || ''}
                  onChange={(e) => setFormData({ ...formData, cnpj: formatCnpj(e.target.value) })}
                  placeholder="00.000.000/0000-00"
                  maxLength={18}
                />
              </div>

              {/* 3. Farmacêutico Responsável */}
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <UserCheck size={14} /> Farmacêutico Responsável
                </label>
                <input
                  type="text"
                  className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                  value={formData.farmaceutico_responsavel || formData.farmaceuticoResponsavel || ''}
                  onChange={(e) => setFormData({ ...formData, farmaceutico_responsavel: e.target.value, farmaceuticoResponsavel: e.target.value })}
                  placeholder="Ex: Dr. Nome Completo"
                />
              </div>

              {/* 4. CRF / Registro Profissional */}
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Scale size={14} /> CRF / Registro Profissional
                </label>
                <input
                  type="text"
                  className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                  value={formData.crf || ''}
                  onChange={(e) => setFormData({ ...formData, crf: e.target.value })}
                  placeholder="Ex: CRF/RJ - 12345"
                />
              </div>

              {/* 5. Horário de Funcionamento */}
              <div className="space-y-3 md:col-span-2 bg-gray-50/70 p-4 sm:p-5 rounded-2xl border border-gray-100">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="text-[11px] font-black text-gray-500 uppercase tracking-widest flex items-center gap-2">
                    <Clock size={14} className="text-emerald-600" /> Horário de Funcionamento (Selo Dinâmico da Loja)
                  </label>
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-gray-600 cursor-pointer">
                    <input
                      type="checkbox"
                      className="rounded border-gray-300 text-emerald-600 focus:ring-emerald-500"
                      checked={Boolean(formData.closed_on_sundays)}
                      onChange={(e) => {
                        const closedSun = e.target.checked;
                        const wOpen = formData.opening_time_weekdays || "07:00";
                        const wClose = formData.closing_time_weekdays || "23:00";
                        const sOpen = formData.opening_time_sundays || "07:00";
                        const sClose = formData.closing_time_sundays || "21:00";
                        const summary = buildOperatingHoursSummary(wOpen, wClose, sOpen, sClose, closedSun, formData.is_24_hours);
                        setFormData({
                          ...formData,
                          closed_on_sundays: closedSun,
                          horario_funcionamento: summary,
                          horarioFuncionamento: summary,
                        });
                      }}
                    />
                    Fechado aos domingos
                  </label>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                  {/* Segunda a Sábado */}
                  <div className="bg-white p-3.5 rounded-xl border border-gray-200/80 space-y-2">
                    <span className="text-[11px] font-extrabold text-gray-700 uppercase tracking-wider block">
                      Segunda a Sábado
                    </span>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <span className="text-[10px] font-bold text-gray-400 uppercase block mb-1">Abertura</span>
                        <input
                          type="time"
                          className="w-full bg-gray-50 border border-gray-200 focus:bg-white focus:border-brand rounded-xl py-2 px-3 outline-none font-bold text-sm text-black"
                          value={formData.opening_time_weekdays || "07:00"}
                          onChange={(e) => {
                            const wOpen = e.target.value;
                            const wClose = formData.closing_time_weekdays || "23:00";
                            const sOpen = formData.opening_time_sundays || "07:00";
                            const sClose = formData.closing_time_sundays || "21:00";
                            const summary = buildOperatingHoursSummary(wOpen, wClose, sOpen, sClose, formData.closed_on_sundays, formData.is_24_hours);
                            setFormData({
                              ...formData,
                              opening_time_weekdays: wOpen,
                              opening_time_saturdays: wOpen,
                              horario_funcionamento: summary,
                              horarioFuncionamento: summary,
                            });
                          }}
                        />
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-gray-400 uppercase block mb-1">Fechamento</span>
                        <input
                          type="time"
                          className="w-full bg-gray-50 border border-gray-200 focus:bg-white focus:border-brand rounded-xl py-2 px-3 outline-none font-bold text-sm text-black"
                          value={formData.closing_time_weekdays || "23:00"}
                          onChange={(e) => {
                            const wOpen = formData.opening_time_weekdays || "07:00";
                            const wClose = e.target.value;
                            const sOpen = formData.opening_time_sundays || "07:00";
                            const sClose = formData.closing_time_sundays || "21:00";
                            const summary = buildOperatingHoursSummary(wOpen, wClose, sOpen, sClose, formData.closed_on_sundays, formData.is_24_hours);
                            setFormData({
                              ...formData,
                              closing_time_weekdays: wClose,
                              closing_time_saturdays: wClose,
                              horario_funcionamento: summary,
                              horarioFuncionamento: summary,
                            });
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {/* Domingo */}
                  <div className={`bg-white p-3.5 rounded-xl border border-gray-200/80 space-y-2 transition-opacity ${formData.closed_on_sundays ? 'opacity-50 pointer-events-none' : ''}`}>
                    <span className="text-[11px] font-extrabold text-gray-700 uppercase tracking-wider block">
                      Domingo
                    </span>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div>
                        <span className="text-[10px] font-bold text-gray-400 uppercase block mb-1">Abertura</span>
                        <input
                          type="time"
                          disabled={Boolean(formData.closed_on_sundays)}
                          className="w-full bg-gray-50 border border-gray-200 focus:bg-white focus:border-brand rounded-xl py-2 px-3 outline-none font-bold text-sm text-black"
                          value={formData.opening_time_sundays || "07:00"}
                          onChange={(e) => {
                            const wOpen = formData.opening_time_weekdays || "07:00";
                            const wClose = formData.closing_time_weekdays || "23:00";
                            const sOpen = e.target.value;
                            const sClose = formData.closing_time_sundays || "21:00";
                            const summary = buildOperatingHoursSummary(wOpen, wClose, sOpen, sClose, formData.closed_on_sundays, formData.is_24_hours);
                            setFormData({
                              ...formData,
                              opening_time_sundays: sOpen,
                              horario_funcionamento: summary,
                              horarioFuncionamento: summary,
                            });
                          }}
                        />
                      </div>
                      <div>
                        <span className="text-[10px] font-bold text-gray-400 uppercase block mb-1">Fechamento</span>
                        <input
                          type="time"
                          disabled={Boolean(formData.closed_on_sundays)}
                          className="w-full bg-gray-50 border border-gray-200 focus:bg-white focus:border-brand rounded-xl py-2 px-3 outline-none font-bold text-sm text-black"
                          value={formData.closing_time_sundays || "21:00"}
                          onChange={(e) => {
                            const wOpen = formData.opening_time_weekdays || "07:00";
                            const wClose = formData.closing_time_weekdays || "23:00";
                            const sOpen = formData.opening_time_sundays || "07:00";
                            const sClose = e.target.value;
                            const summary = buildOperatingHoursSummary(wOpen, wClose, sOpen, sClose, formData.closed_on_sundays, formData.is_24_hours);
                            setFormData({
                              ...formData,
                              closing_time_sundays: sClose,
                              horario_funcionamento: summary,
                              horarioFuncionamento: summary,
                            });
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </div>

                <div>
                  <span className="text-[10px] font-bold text-gray-400 uppercase block mb-1">
                    Texto exibido no rodapé (sincronizado automaticamente ou personalizado)
                  </span>
                  <input
                    type="text"
                    className="w-full bg-white border-2 border-gray-200/80 focus:border-brand rounded-2xl py-3 px-4 outline-none transition-all font-bold text-sm text-black"
                    value={formData.horario_funcionamento || formData.horarioFuncionamento || ''}
                    onChange={(e) => {
                      const val = e.target.value;
                      const parsed = parseOperatingHoursFromText(val);
                      setFormData({
                        ...formData,
                        horario_funcionamento: val,
                        horarioFuncionamento: val,
                        opening_time_weekdays: parsed.weekdays.open,
                        closing_time_weekdays: parsed.weekdays.close,
                        opening_time_saturdays: parsed.saturday.open,
                        closing_time_saturdays: parsed.saturday.close,
                        opening_time_sundays: parsed.sunday.open,
                        closing_time_sundays: parsed.sunday.close,
                        closed_on_sundays: parsed.sunday.closed,
                        is_24_hours: parsed.is24Hours,
                      });
                    }}
                    placeholder="Ex: Segunda a sábado das 07h às 23h e Domingo das 07h às 21h"
                  />
                </div>
              </div>

              {/* 6. Telefone de Contato / Atendimento */}
              <div className="space-y-2">
                <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                  <Phone size={14} /> Telefone de Contato / Atendimento
                </label>
                <input
                  type="text"
                  className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                  value={formData.telefone_contato || ''}
                  onChange={(e) => setFormData({ ...formData, telefone_contato: formatPhone(e.target.value) })}
                  placeholder="Ex: (22) 99876-5432"
                  maxLength={15}
                />
              </div>
            </div>
          </div>

          <div className="border-t border-gray-50 pt-8">
             <div className="mb-6">
                 <h3 className="text-lg font-black text-gray-900">Personalização da Loja</h3>
                 <p className="text-sm text-gray-500">Defina os textos que aparecem no topo da sua loja online.</p>
             </div>
             <div className="grid grid-cols-1 md:grid-cols-2 gap-10">
                <div className="space-y-2">
                    <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                      <Type size={14} /> Título do Banner
                    </label>
                    <input 
                      type="text"
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                      value={formData.bannerTitle || ''}
                      onChange={(e) => setFormData({ ...formData, bannerTitle: e.target.value })}
                      placeholder={formData.name || "Ex: Bem-vindo..."}
                    />
                </div>
                <div className="space-y-2">
                    <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center gap-2">
                      <MessageSquare size={14} /> Subtítulo / Frase de Efeito
                    </label>
                    <input 
                      type="text"
                      className="w-full bg-gray-50 border-2 border-transparent focus:bg-white focus:border-brand rounded-2xl py-4 px-6 outline-none transition-all font-bold text-black"
                      value={formData.bannerSubtitle || ''}
                      onChange={(e) => setFormData({ ...formData, bannerSubtitle: e.target.value })}
                      placeholder="Ex: Encontre seus medicamentos aqui..."
                    />
                </div>
             </div>
          </div>

          <div className="border-t border-gray-50 pt-8">
             <div className="mb-6 flex items-center justify-between">
                 <div>
                     <h3 className="text-lg font-black text-gray-900">Banners Inteligentes</h3>
                     <p className="text-sm text-gray-500">Alterne automaticamente o banner da loja com base na categoria ou busca do cliente.</p>
                 </div>
                 <label className="relative inline-flex items-center cursor-pointer">
                    <input 
                        type="checkbox" 
                        className="sr-only peer" 
                        checked={formData.enableSmartBanners || false}
                        onChange={(e) => setFormData({ ...formData, enableSmartBanners: e.target.checked })}
                    />
                    <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-brand"></div>
                 </label>
             </div>
             
             {formData.enableSmartBanners && (
                 <div className="grid grid-cols-1 md:grid-cols-2 gap-6 mt-6">
                    {[
                        { id: 'health', label: 'Saúde / Imunidade', desc: 'Exibido para vitaminas, gripes, etc.' },
                        { id: 'beauty', label: 'Higiene / Beleza', desc: 'Exibido para dermocosméticos, perfumaria.' },
                        { id: 'kids', label: 'Infantil', desc: 'Exibido para fraldas, leites, bebê.' },
                        { id: 'default', label: 'Padrão / Entrega Rápida', desc: 'Exibido quando nenhuma categoria específica é detectada.' }
                    ].map(banner => {
                        const currentConfig = formData.smartBanners?.[banner.id] || { enabled: true, imageUrl: '' };
                        return (
                            <div key={banner.id} className="bg-gray-50 p-5 rounded-3xl border border-gray-100 flex flex-col gap-4">
                                <div className="flex items-center justify-between">
                                    <div>
                                        <h4 className="font-black text-gray-900">{banner.label}</h4>
                                        <p className="text-[10px] uppercase font-bold text-gray-500 tracking-widest">{banner.desc}</p>
                                    </div>
                                    <label className="relative inline-flex items-center cursor-pointer">
                                        <input 
                                            type="checkbox" 
                                            className="sr-only peer" 
                                            checked={currentConfig.enabled}
                                            onChange={(e) => {
                                                setFormData({
                                                    ...formData,
                                                    smartBanners: {
                                                        ...(formData.smartBanners || {}),
                                                        [banner.id]: { ...currentConfig, enabled: e.target.checked }
                                                    }
                                                });
                                            }}
                                        />
                                        <div className="w-11 h-6 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-5 after:w-5 after:transition-all peer-checked:bg-brand"></div>
                                    </label>
                                </div>
                                
                                <div className="space-y-2">
                                    <label className="text-[10px] font-black text-gray-400 uppercase tracking-widest">Imagem Personalizada (Opcional)</label>
                                    <div className="flex gap-2">
                                        <input 
                                            type="text"
                                            className="flex-1 bg-white border border-gray-200 rounded-xl py-2 px-3 outline-none focus:border-brand transition-all text-xs font-bold text-gray-800"
                                            value={currentConfig.imageUrl || ''}
                                            onChange={(e) => {
                                                setFormData({
                                                    ...formData,
                                                    smartBanners: {
                                                        ...(formData.smartBanners || {}),
                                                        [banner.id]: { ...currentConfig, imageUrl: e.target.value }
                                                    }
                                                });
                                            }}
                                            placeholder="URL da imagem (https://...)"
                                        />
                                        {currentConfig.imageUrl && (
                                            <img src={currentConfig.imageUrl} alt="Preview" className="w-10 h-10 rounded-lg object-cover border border-gray-200" />
                                        )}
                                    </div>
                                    <p className="text-[9px] text-gray-400 font-medium">Deixe em branco para usar a imagem padrão do sistema.</p>
                                </div>
                            </div>
                        );
                    })}
                 </div>
             )}
          </div>

          <div className="border-t border-gray-50 pt-8 mb-8 mt-8">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 mb-6">
                  <div>
                      <div className="flex flex-wrap items-center gap-2.5 mb-1">
                          <h3 className="text-lg font-black text-gray-900 flex items-center gap-2">
                              <Store size={20} className="text-brand" />{' '}
                              {isInovafarmaErp
                                ? 'Integração com ERP / PDV (Inovafarma - Portal PS)'
                                : isSiagoldErp
                                  ? 'Integração com ERP / PDV (Siagold)'
                                  : `Integração com ERP / PDV (${getErpDisplayName(activeErpType)})`}
                          </h3>
                          {isInovafarmaErp ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-emerald-700 text-xs font-extrabold">
                                  <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                                  Sincronização Automática Ativa (a cada 15 min)
                              </span>
                          ) : isSiagoldErp ? (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-blue-50 border border-blue-200 text-blue-700 text-xs font-extrabold">
                                  <span className="w-2 h-2 rounded-full bg-blue-500 animate-pulse" />
                                  Integração via Agente Desktop Local (Siagold)
                              </span>
                          ) : (
                              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-gray-100 border border-gray-200 text-gray-700 text-xs font-extrabold">
                                  <span className="w-2 h-2 rounded-full bg-emerald-500" />
                                  Integração via Agente Desktop / Webhook PDV
                              </span>
                          )}
                      </div>
                      {isInovafarmaErp ? (
                          <p className="text-sm text-gray-500">
                              Arquitetura oficial 100% via consultas ativas (<span className="font-mono text-xs">GET /api/v1/&#123;integracao&#125;/...</span>) e envio/conciliação de pedidos (<span className="font-mono text-xs">POST /Venda</span> &amp; <span className="font-mono text-xs">GET /vendaporid</span>).
                          </p>
                      ) : isSiagoldErp ? (
                          <p className="text-sm text-gray-500">
                              Sincronização automática de catálogo, preços, ofertas e estoque via Agente Desktop FarmaFlow conectado ao banco de dados local do Siagold.
                          </p>
                      ) : (
                          <p className="text-sm text-gray-500">
                              Sincronização de estoque, preços e pedidos via Agente Desktop FarmaFlow ou Webhooks REST padrão (<span className="font-mono text-xs">Header: x-api-key</span>).
                          </p>
                      )}
                  </div>

                  {isInovafarmaErp && (
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <button
                              type="button"
                              onClick={handleApplyHomologacaoPreset}
                              className="px-3.5 py-2.5 rounded-2xl border border-amber-200 bg-amber-50 hover:bg-amber-100 text-xs font-bold text-amber-800 flex items-center gap-1.5 transition-all cursor-pointer"
                              title="Preenche automaticamente os dados oficiais de Homologação do Portal PS"
                          >
                              <Zap size={14} /> Preencher Homologação
                          </button>
                          <button
                              type="button"
                              onClick={handleTestInovafarmaConnectivity}
                              disabled={isTestingInovafarmaServer}
                              className="px-3.5 py-2.5 rounded-2xl border border-blue-200 bg-blue-50 hover:bg-blue-100 disabled:opacity-60 text-xs font-bold text-blue-800 flex items-center gap-1.5 transition-all cursor-pointer"
                              title="Testa GET /api/v1/{integracao}/server para validar conexão com o banco da farmácia"
                          >
                              {isTestingInovafarmaServer ? (
                                  <Loader2 size={14} className="animate-spin" />
                              ) : (
                                  <ShieldCheck size={14} />
                              )}
                              Testar Conectividade (/server)
                          </button>
                          <button
                              type="button"
                              onClick={handleReconcileInovafarmaOrders}
                              disabled={isReconcilingInovafarma}
                              className="px-3.5 py-2.5 rounded-2xl border border-purple-200 bg-purple-50 hover:bg-purple-100 disabled:opacity-60 text-xs font-bold text-purple-800 flex items-center gap-1.5 transition-all cursor-pointer"
                              title="Consulta GET /api/v1/{integracao}/vendaporid/{codigoVendaOnLine} nos pedidos enviados"
                          >
                              {isReconcilingInovafarma ? (
                                  <Loader2 size={14} className="animate-spin" />
                              ) : (
                                  <History size={14} />
                              )}
                              Conciliar Vendas (/vendaporid)
                          </button>
                          <button
                              type="button"
                              onClick={handleSyncInovafarmaNow}
                              disabled={isSyncingInovafarma}
                              className="px-5 py-2.5 rounded-2xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-xs uppercase tracking-wider flex items-center gap-2 shadow-lg shadow-emerald-600/20 transition-all cursor-pointer"
                          >
                              {isSyncingInovafarma ? (
                                  <>
                                      <Loader2 size={16} className="animate-spin" />
                                      {inovafarmaSyncProgressText || 'Sincronizando...'}
                                  </>
                              ) : (
                                  <>
                                      <RefreshCw size={16} />
                                      SINCRONIZAR AGORA COM INOVAFARMA
                                  </>
                              )}
                          </button>
                      </div>
                  )}
              </div>

              {isInovafarmaErp && inovafarmaFeedback && (
                  <div
                      className={`mb-6 p-5 rounded-3xl border flex flex-col gap-2 ${
                          inovafarmaFeedback.type === 'success'
                              ? 'bg-emerald-50/90 border-emerald-200 text-emerald-900'
                              : 'bg-red-50/90 border-red-200 text-red-900'
                      }`}
                  >
                      <div className="flex items-start justify-between gap-3">
                          <div className="flex items-center gap-2 font-black text-sm">
                              {inovafarmaFeedback.type === 'success' ? (
                                  <CheckCircle size={18} className="text-emerald-600 shrink-0" />
                              ) : (
                                  <AlertTriangle size={18} className="text-red-600 shrink-0" />
                              )}
                              <span>{inovafarmaFeedback.message}</span>
                          </div>
                          <button
                              type="button"
                              onClick={() => setInovafarmaFeedback(null)}
                              className="text-xs font-bold opacity-60 hover:opacity-100"
                          >
                              Fechar
                          </button>
                      </div>
                      {inovafarmaFeedback.details && (
                          <p className="text-xs opacity-80 leading-relaxed pl-6">{inovafarmaFeedback.details}</p>
                      )}
                      {inovafarmaFeedback.stats && (
                          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mt-2 pl-6">
                              <div className="bg-white/80 rounded-2xl p-3 border border-emerald-100">
                                  <span className="block text-[10px] font-bold uppercase text-gray-400">Recebidos da API</span>
                                  <span className="text-lg font-black text-gray-900">{inovafarmaFeedback.stats.totalFetched}</span>
                              </div>
                              <div className="bg-white/80 rounded-2xl p-3 border border-emerald-100">
                                  <span className="block text-[10px] font-bold uppercase text-emerald-600">Novos Produtos</span>
                                  <span className="text-lg font-black text-emerald-700">{inovafarmaFeedback.stats.insertedCount}</span>
                              </div>
                              <div className="bg-white/80 rounded-2xl p-3 border border-emerald-100">
                                  <span className="block text-[10px] font-bold uppercase text-blue-600">Atualizados</span>
                                  <span className="text-lg font-black text-blue-700">{inovafarmaFeedback.stats.updatedCount}</span>
                              </div>
                              <div className="bg-white/80 rounded-2xl p-3 border border-emerald-100">
                                  <span className="block text-[10px] font-bold uppercase text-gray-400">Ignorados</span>
                                  <span className="text-lg font-black text-gray-600">{inovafarmaFeedback.stats.skippedCount}</span>
                              </div>
                          </div>
                      )}
                  </div>
              )}

              <div className="bg-gray-50/50 p-6 rounded-3xl border border-gray-100 space-y-6">
                  {/* Linha 1: Seleção do Sistema ERP / PDV */}
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                      <div>
                          <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                              Sistema ERP / PDV
                          </label>
                          <select
                              value={
                                  isInovafarmaErp
                                      ? 'inovafarma'
                                      : isSiagoldErp
                                        ? 'siagold'
                                        : activeErpType || 'custom'
                              }
                              onChange={(e) => {
                                  const nextErp = e.target.value;
                                  setInovafarmaFeedback(null);
                                  setFormData((prev) => ({
                                      ...prev,
                                      erpType: nextErp,
                                      erp_type: nextErp,
                                      integration_type: nextErp,
                                  }));
                              }}
                              className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-bold text-sm text-gray-800 outline-none focus:ring-2 focus:ring-brand"
                          >
                              <option value="siagold">Siagold (Agente Desktop)</option>
                              <option value="inovafarma">Inovafarma (Portal PS)</option>
                              <option value="softpharma">Softpharma</option>
                              <option value="trier">Trier Sistemas</option>
                              <option value="linx">Linx / Big</option>
                              <option value="hos">HOS Sistemas</option>
                              <option value="custom">Outro ERP / Webhook Padrão</option>
                              {activeErpType &&
                                  !['siagold', 'inovafarma', 'softpharma', 'trier', 'linx', 'hos', 'custom'].includes(activeErpType) &&
                                  !isInovafarmaErp &&
                                  !isSiagoldErp && (
                                      <option value={activeErpType}>{getErpDisplayName(activeErpType)}</option>
                                  )}
                          </select>
                      </div>

                      {isInovafarmaErp ? (
                          <div className="md:col-span-2">
                              <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                  URL da API Inovafarma
                              </label>
                              <input
                                  type="text"
                                  placeholder="https://integracao.portalps.app"
                                  value={formData.erpBaseUrl ?? formData.erp_base_url ?? formData.erpUrl ?? INOVAFARMA_DEFAULT_API_URL}
                                  onChange={(e) => {
                                      const rawVal = e.target.value;
                                      const routeMatch = rawVal.match(/\/api\/v1\/([^/?#[\]()]+)/i);
                                      const extractedSlug = routeMatch?.[1]?.trim();
                                      setFormData({
                                          ...formData,
                                          erpBaseUrl: rawVal,
                                          erp_base_url: rawVal,
                                          erpUrl: rawVal,
                                          ...(extractedSlug && extractedSlug.toLowerCase() !== 'api' && extractedSlug.toLowerCase() !== 'login'
                                              ? { erpRouteId: extractedSlug, erp_route_id: extractedSlug }
                                              : {}),
                                      });
                                  }}
                                  onBlur={(e) => {
                                      const parsed = parseInovafarmaUrlAndRoute(
                                          e.target.value,
                                          formData.erpRouteId ?? formData.erp_route_id,
                                      );
                                      setFormData((prev) => ({
                                          ...prev,
                                          erpBaseUrl: parsed.origin,
                                          erp_base_url: parsed.origin,
                                          erpUrl: parsed.origin,
                                          erpRouteId: parsed.routeId,
                                          erp_route_id: parsed.routeId,
                                      }));
                                  }}
                                  className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                              />
                              <p className="text-[10px] text-gray-400 mt-1">
                                  O sistema extrai automaticamente a origem (<code className="bg-gray-100 px-1 rounded">https://integracao.portalps.app</code>) para o <code className="bg-gray-100 px-1 rounded">POST /api/login</code> mesmo se você colar <code className="bg-gray-100 px-1 rounded">/api/v1/homologacao</code>.
                              </p>
                          </div>
                      ) : (
                          <div className="md:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4">
                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      ID da Loja (`tenantId` no Agente Desktop)
                                  </label>
                                  <div className="flex items-center gap-2">
                                      <input
                                          type="text"
                                          readOnly
                                          value={formData.id || config.id || ''}
                                          className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none"
                                      />
                                      <button
                                          type="button"
                                          onClick={() => handleCopyText(formData.id || config.id || '', 'tenant_id')}
                                          title="Copiar ID da Loja"
                                          className="p-3.5 bg-white border border-gray-200 hover:bg-gray-100 rounded-2xl text-gray-600 text-xs font-bold shrink-0"
                                      >
                                          {copiedField === 'tenant_id' ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
                                      </button>
                                  </div>
                              </div>

                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      Token de Integração PDV / Agente (`x-api-key`)
                                  </label>
                                  <div className="flex items-center gap-2">
                                      <input
                                          type="text"
                                          placeholder="Chave de autenticação do Agente / Webhook"
                                          value={formData.integrationToken || ''}
                                          onChange={(e) => setFormData({ ...formData, integrationToken: e.target.value })}
                                          className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                      />
                                      <button
                                          type="button"
                                          onClick={() => {
                                              const generated = (typeof crypto !== 'undefined' && crypto.randomUUID)
                                                  ? crypto.randomUUID()
                                                  : `ff_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
                                              setFormData({ ...formData, integrationToken: generated });
                                          }}
                                          title="Gerar novo token"
                                          className="p-3.5 bg-white border border-gray-200 hover:bg-gray-100 rounded-2xl text-gray-600 text-xs font-bold shrink-0"
                                      >
                                          <Key size={16} />
                                      </button>
                                      {formData.integrationToken && (
                                          <button
                                              type="button"
                                              onClick={() => handleCopyText(formData.integrationToken || '', 'token')}
                                              title="Copiar Token"
                                              className="p-3.5 bg-white border border-gray-200 hover:bg-gray-100 rounded-2xl text-gray-600 text-xs font-bold shrink-0"
                                          >
                                              {copiedField === 'token' ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
                                          </button>
                                      )}
                                  </div>
                              </div>
                          </div>
                      )}
                  </div>

                  {/* Painel exclusivo Inovafarma (Portal PS) */}
                  {isInovafarmaErp && (
                      <>
                          {/* Linha logo abaixo de URL da API Inovafarma: Slug / Identificador da Rota ({integracao}) e CNPJ da Integração (Header cnpj) */}
                          <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-gray-200/70">
                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      Slug / Identificador da Rota (`&#123;integracao&#125;`)
                                  </label>
                                  <input
                                      type="text"
                                      placeholder="homologacao"
                                      value={formData.erpRouteId ?? formData.erp_route_id ?? INOVAFARMA_DEFAULT_ROUTE_ID}
                                      onChange={(e) =>
                                          setFormData({
                                              ...formData,
                                              erpRouteId: e.target.value,
                                              erp_route_id: e.target.value,
                                          })
                                      }
                                      className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                  />
                                  <p className="text-[10px] text-gray-400 mt-1">
                                      Ex: <code className="bg-gray-100 px-1 rounded">homologacao</code>. Monta <code className="bg-gray-100 px-1 rounded">{`${parseInovafarmaUrlAndRoute(formData.erpBaseUrl ?? formData.erp_base_url ?? formData.erpUrl, formData.erpRouteId ?? formData.erp_route_id).v1BaseUrl}/{recurso}`}</code>.
                                  </p>
                              </div>

                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      CNPJ da Integração (Header `cnpj`)
                                  </label>
                                  <input
                                      type="text"
                                      placeholder="02433981097173"
                                      value={formData.erpCnpj ?? formData.erp_cnpj ?? formData.cnpj ?? ''}
                                      onChange={(e) =>
                                          setFormData({
                                              ...formData,
                                              erpCnpj: e.target.value,
                                              erp_cnpj: e.target.value,
                                          })
                                      }
                                      maxLength={18}
                                      className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                  />
                                  <p className="text-[10px] text-gray-400 mt-1">
                                      Permite testar com <code className="bg-gray-100 px-1 rounded">02433981097173</code> sem alterar o CNPJ principal da loja.
                                  </p>
                              </div>
                          </div>

                          {/* Linha 2: Credenciais de Autenticação Inovafarma (erp_login, erp_password, erp_api_key opcional e Token Webhook) */}
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 pt-4 border-t border-gray-200/70">
                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      Login da API (`erp_login`)
                                  </label>
                                  <input
                                      type="text"
                                      autoComplete="off"
                                      placeholder="homologacao@inovafarma.com.br"
                                      value={formData.erp_login ?? formData.erpApiLogin ?? formData.erp_api_login ?? ''}
                                      onChange={(e) =>
                                          setFormData({
                                              ...formData,
                                              erp_login: e.target.value,
                                              erpApiLogin: e.target.value,
                                              erp_api_login: e.target.value,
                                          })
                                      }
                                      className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-800 outline-none focus:ring-2 focus:ring-brand"
                                  />
                                  <p className="text-[10px] text-gray-400 mt-1.5">
                                      Autentica em <code className="bg-gray-100 px-1 rounded">POST /api/login</code> (validade de 30 dias em cache).
                                  </p>
                              </div>

                              <div>
                                  <div className="flex items-center justify-between mb-2">
                                      <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest">
                                          Senha da API (`erp_password`)
                                      </label>
                                      {(formData.hasErpApiPassword || formData.has_erp_api_password) && !formData.erpApiPassword && (
                                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 border border-emerald-200 text-[10px] font-black text-emerald-700 uppercase tracking-wider">
                                              <ShieldCheck size={12} /> Salva
                                          </span>
                                      )}
                                  </div>
                                  <input
                                      type="password"
                                      autoComplete="new-password"
                                      placeholder={
                                          formData.hasErpApiPassword || formData.has_erp_api_password
                                              ? '•••••••••••• (Digite para alterar)'
                                              : 'Senha da API do Inovafarma'
                                      }
                                      value={formData.erp_password ?? formData.erpApiPassword ?? ''}
                                      onChange={(e) =>
                                          setFormData({
                                              ...formData,
                                              erp_password: e.target.value,
                                              erpApiPassword: e.target.value,
                                              erp_api_password: e.target.value,
                                          })
                                      }
                                      className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-800 outline-none focus:ring-2 focus:ring-brand"
                                  />
                                  <p className="text-[10px] text-gray-400 mt-1.5">
                                      Criptografada (AES-256-GCM) e nunca exposta em texto plano.
                                  </p>
                              </div>

                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      ApiKey Adicional (`erp_api_key` - Opcional)
                                  </label>
                                  <input
                                      type="text"
                                      autoComplete="off"
                                      placeholder="Opcional (Header ApiKey)"
                                      value={formData.erpApiKey ?? formData.erp_api_key ?? ''}
                                      onChange={(e) =>
                                          setFormData({
                                              ...formData,
                                              erpApiKey: e.target.value,
                                              erp_api_key: e.target.value,
                                          })
                                      }
                                      className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                  />
                                  <p className="text-[10px] text-gray-400 mt-1.5">
                                      Enviada no header <code className="bg-gray-100 px-1 rounded">ApiKey</code> caso exigida no credenciamento.
                                  </p>
                              </div>

                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      Token Webhook Outros ERPs (`x-api-key`)
                                  </label>
                                  <div className="flex items-center gap-2">
                                      <input
                                          type="text"
                                          placeholder="Chave do Webhook"
                                          value={formData.integrationToken || ''}
                                          onChange={(e) => setFormData({ ...formData, integrationToken: e.target.value })}
                                          className="w-full p-3.5 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                      />
                                      <button
                                          type="button"
                                          onClick={() => {
                                              const generated = (typeof crypto !== 'undefined' && crypto.randomUUID)
                                                  ? crypto.randomUUID()
                                                  : `ff_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
                                              setFormData({ ...formData, integrationToken: generated });
                                          }}
                                          title="Gerar novo token"
                                          className="p-3.5 bg-white border border-gray-200 hover:bg-gray-100 rounded-2xl text-gray-600 text-xs font-bold shrink-0"
                                      >
                                          <Key size={16} />
                                      </button>
                                      {formData.integrationToken && (
                                          <button
                                              type="button"
                                              onClick={() => handleCopyText(formData.integrationToken || '', 'token')}
                                              title="Copiar Token"
                                              className="p-3.5 bg-white border border-gray-200 hover:bg-gray-100 rounded-2xl text-gray-600 text-xs font-bold shrink-0"
                                          >
                                              {copiedField === 'token' ? <Check size={16} className="text-emerald-600" /> : <Copy size={16} />}
                                          </button>
                                      )}
                                  </div>
                              </div>
                          </div>

                          {/* Linha 3: Modo de Sincronização (/produtos vs /produtosalterados com janela máx 31 dias) e Watermarks */}
                          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-4 border-t border-gray-200/70">
                              <div>
                                  <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                      Modo de Sincronização (offset=1, limit=500)
                                  </label>
                                  <select
                                      value={inovafarmaSyncMode}
                                      onChange={(e) => setInovafarmaSyncMode(e.target.value as 'full' | 'delta')}
                                      className="w-full p-3 bg-white border border-gray-200 rounded-2xl font-bold text-xs text-gray-800 outline-none focus:ring-2 focus:ring-brand"
                                  >
                                      <option value="full">Carga Inicial Completa (/produtos)</option>
                                      <option value="delta">Sincronização Incremental (/produtosalterados - máx. 31 dias)</option>
                                  </select>
                              </div>

                              {inovafarmaSyncMode === 'full' && (
                                  <div className="md:col-span-2 flex flex-wrap items-center justify-between gap-3 bg-white p-3 rounded-2xl border border-gray-100 text-xs text-gray-600">
                                      <div className="flex flex-wrap items-center gap-3">
                                          <div className="flex items-center gap-1.5">
                                              <Clock size={14} className="text-emerald-600" />
                                              <span className="font-bold">Último Sync Produtos:</span>
                                              <span className="font-mono">
                                                  {formData.lastProductSync || formData.last_product_sync
                                                      ? new Date(formData.lastProductSync || formData.last_product_sync || '').toLocaleString('pt-BR')
                                                      : 'Aguardando 1ª carga'}
                                              </span>
                                          </div>
                                          {(formData.erpTokenExpiration || formData.erp_token_expiration) && (
                                              <div className="flex items-center gap-1.5 pl-3 border-l border-gray-200">
                                                  <ShieldCheck size={14} className="text-blue-600" />
                                                  <span className="font-bold">Token Cache válido até:</span>
                                                  <span className="font-mono">
                                                      {new Date(formData.erpTokenExpiration || formData.erp_token_expiration || '').toLocaleDateString('pt-BR')}
                                                  </span>
                                              </div>
                                          )}
                                      </div>
                                      <button
                                          type="button"
                                          onClick={handleSyncInovafarmaNow}
                                          disabled={isSyncingInovafarma}
                                          className="px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white font-black text-[11px] uppercase tracking-wider flex items-center gap-2 shadow-md shadow-emerald-600/20 transition-all cursor-pointer shrink-0"
                                      >
                                          {isSyncingInovafarma ? (
                                              <>
                                                  <Loader2 size={14} className="animate-spin" />
                                                  {inovafarmaSyncProgressText || 'Sincronizando...'}
                                              </>
                                          ) : (
                                              <>
                                                  <RefreshCw size={14} />
                                                  SINCRONIZAR AGORA COM INOVAFARMA
                                              </>
                                          )}
                                      </button>
                                  </div>
                              )}

                              {inovafarmaSyncMode === 'delta' && (
                                  <>
                                      <div>
                                          <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                              Data Inicial (AAAA-MM-DD)
                                          </label>
                                          <input
                                              type="date"
                                              value={inovafarmaDateInicial}
                                              onChange={(e) => setInovafarmaDateInicial(e.target.value)}
                                              className="w-full p-3 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                          />
                                      </div>
                                      <div>
                                          <label className="block text-[11px] font-black text-gray-400 uppercase tracking-widest mb-2">
                                              Data Final (AAAA-MM-DD - Janela máx. 31 dias)
                                          </label>
                                          <input
                                              type="date"
                                              value={inovafarmaDateFinal}
                                              onChange={(e) => setInovafarmaDateFinal(e.target.value)}
                                              className="w-full p-3 bg-white border border-gray-200 rounded-2xl font-mono text-xs text-gray-700 outline-none focus:ring-2 focus:ring-brand"
                                          />
                                      </div>
                                  </>
                              )}
                          </div>
                      </>
                  )}

                  {/* Painel dedicado quando a loja usa Siagold ou outro ERP */}
                  {!isInovafarmaErp && (
                      <div className="pt-4 border-t border-gray-200/70">
                          <div className="bg-white p-5 rounded-2xl border border-gray-200/80 space-y-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                  <div className="flex items-center gap-2">
                                      <ShieldCheck size={18} className="text-emerald-600 shrink-0" />
                                      <h4 className="font-black text-gray-900 text-sm">
                                          {isSiagoldErp
                                              ? 'Método de Integração Ativo: Siagold (Agente Desktop Local)'
                                              : `Método de Integração Ativo: ${getErpDisplayName(activeErpType)}`}
                                      </h4>
                                  </div>
                                  <div className="flex items-center gap-1.5 text-xs text-gray-600 bg-gray-50 px-3 py-1 rounded-xl border border-gray-100">
                                      <Clock size={13} className="text-emerald-600" />
                                      <span className="font-bold">Última Sincronização:</span>
                                      <span className="font-mono">
                                          {formData.lastProductSync || formData.last_product_sync
                                              ? new Date(formData.lastProductSync || formData.last_product_sync || '').toLocaleString('pt-BR')
                                              : 'Aguardando sincronização do Agente'}
                                      </span>
                                  </div>
                              </div>
                              <p className="text-xs text-gray-600 leading-relaxed">
                                  {isSiagoldErp
                                      ? 'Esta unidade utiliza o Agente Desktop FarmaFlow integrado ao banco de dados do Siagold. O agente sincroniza automaticamente Código Interno, EAN, Nome/Apresentação, Preço de Venda, Preço Promocional, Saldo de Estoque, Fabricante/Laboratório, Departamento/Grupo e Classificação (Genérico/Retenção de Receita) usando o ID da Loja e o Token x-api-key acima.'
                                      : 'Esta unidade realiza a sincronização de catálogo, estoque e pedidos por meio do Agente Desktop FarmaFlow ou via chamadas REST autenticadas com o Token x-api-key acima.'}
                              </p>
                          </div>
                      </div>
                  )}

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-4 border-t border-gray-200/70">
                      <div className="bg-white p-4 rounded-2xl border border-gray-100">
                          <div className="flex items-center justify-between mb-1.5">
                              <span className="text-[10px] font-black uppercase tracking-wider text-emerald-700">
                                  Webhook PDV - Baixa de Venda (POST)
                              </span>
                              <span className="text-[10px] font-mono bg-gray-100 px-2 py-0.5 rounded text-gray-600">
                                  Header: x-api-key
                              </span>
                          </div>
                          <div className="flex items-center gap-2">
                              <input
                                  type="text"
                                  readOnly
                                  value={`${typeof window !== 'undefined' ? window.location.origin : ''}/api/integration/venda`}
                                  className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-mono text-gray-600"
                              />
                              <button
                                  type="button"
                                  onClick={() =>
                                      handleCopyText(
                                          `${typeof window !== 'undefined' ? window.location.origin : ''}/api/integration/venda`,
                                          'venda_url',
                                      )
                                  }
                                  className="px-3 py-2 bg-gray-100 hover:bg-gray-200 rounded-xl text-xs font-bold text-gray-700 flex items-center gap-1 shrink-0"
                              >
                                  {copiedField === 'venda_url' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                                  {copiedField === 'venda_url' ? 'Copiado' : 'Copiar'}
                              </button>
                          </div>
                      </div>

                      <div className="bg-white p-4 rounded-2xl border border-gray-100">
                          <div className="flex items-center justify-between mb-1.5">
                              <span className="text-[10px] font-black uppercase tracking-wider text-blue-700">
                                  Webhook PDV - Entrada de Compra (POST)
                              </span>
                              <span className="text-[10px] font-mono bg-gray-100 px-2 py-0.5 rounded text-gray-600">
                                  Header: x-api-key
                              </span>
                          </div>
                          <div className="flex items-center gap-2">
                              <input
                                  type="text"
                                  readOnly
                                  value={`${typeof window !== 'undefined' ? window.location.origin : ''}/api/integration/compra`}
                                  className="w-full bg-gray-50 border border-gray-200 rounded-xl px-3 py-2 text-xs font-mono text-gray-600"
                              />
                              <button
                                  type="button"
                                  onClick={() =>
                                      handleCopyText(
                                          `${typeof window !== 'undefined' ? window.location.origin : ''}/api/integration/compra`,
                                          'compra_url',
                                      )
                                  }
                                  className="px-3 py-2 bg-gray-100 hover:bg-gray-200 rounded-xl text-xs font-bold text-gray-700 flex items-center gap-1 shrink-0"
                              >
                                  {copiedField === 'compra_url' ? <Check size={14} className="text-emerald-600" /> : <Copy size={14} />}
                                  {copiedField === 'compra_url' ? 'Copiado' : 'Copiar'}
                              </button>
                          </div>
                      </div>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-4 border-t border-gray-200/70">
                      <div className="flex-1">
                          <h4 className="font-black text-gray-900 text-sm">Ignorar Preços do ERP (Preservar Preços Manuais / Planilha)</h4>
                          <p className="text-xs text-gray-500 mt-1">
                              Ative para manter os preços que você cadastra manualmente ou envia via planilha no FarmaFlow. Quando ativo, a sincronização com {isInovafarmaErp ? 'o Inovafarma e o PDV' : 'o ERP e o Agente Desktop'} atualizará apenas o estoque, mantendo seus preços intactos.
                          </p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer shrink-0">
                         <input 
                             type="checkbox" 
                             className="sr-only peer" 
                             checked={formData.ignore_erp_prices || false}
                             onChange={(e) => setFormData({ ...formData, ignore_erp_prices: e.target.checked })}
                         />
                         <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-brand"></div>
                      </label>
                  </div>

                  <div className="flex items-center justify-between gap-4 pt-4 border-t border-gray-200/70">
                      <div className="flex-1">
                          <h4 className="font-black text-gray-900 text-sm">Ignorar campanhas da aba Promoção (usar apenas Preço Prom. do produto)</h4>
                          <p className="text-xs text-gray-500 mt-1">
                              Quando ativado, o Aplicativo PC ignora todas as campanhas da aba Promoção do InovaFarma (ex: Sextou com Força) e utiliza exclusivamente o campo <strong>PREÇO PROM.</strong> da aba Estoque do próprio produto (quando &gt; 0 e menor que o Preço Venda).
                          </p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer shrink-0">
                         <input 
                             type="checkbox" 
                             className="sr-only peer" 
                             checked={Boolean(
                               formData.deliverySettings?.ignore_promotion_campaigns ??
                               formData.deliverySettings?.ignorePromotionCampaigns
                             )}
                             onChange={(e) => {
                               const checked = e.target.checked;
                               setFormData({
                                 ...formData,
                                 deliverySettings: {
                                   ...(formData.deliverySettings || { enabled: false, fee: 0 }),
                                   ignore_promotion_campaigns: checked,
                                   ignorePromotionCampaigns: checked,
                                 },
                               });
                               if (config.id) {
                                 fetch('/api/v1/agent/promotion-settings', {
                                   method: 'POST',
                                   headers: { 'Content-Type': 'application/json' },
                                   body: JSON.stringify({
                                     tenant_id: config.id,
                                     ignore_promotion_campaigns: checked,
                                   }),
                                 }).catch(() => {});
                               }
                             }}
                         />
                         <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-brand"></div>
                      </label>
                  </div>

                  {/* Logs Recentes da Integração ERP/PDV */}
                  <div className="pt-4 border-t border-gray-200/70">
                      <div className="flex items-center justify-between mb-3">
                          <h4 className="font-black text-gray-800 text-xs uppercase tracking-wider flex items-center gap-1.5">
                              <History size={15} className="text-gray-500" /> Logs Recentes de Sincronização e Webhooks PDV
                          </h4>
                          <button
                              type="button"
                              onClick={() => fetchTenantIntegrationLogs(config.id)}
                              disabled={isLoadingLogs}
                              className="text-xs font-bold text-gray-500 hover:text-gray-800 flex items-center gap-1"
                          >
                              <RefreshCw size={13} className={isLoadingLogs ? 'animate-spin' : ''} /> Atualizar Logs
                          </button>
                      </div>

                      {integrationLogs.length === 0 ? (
                          <div className="bg-white rounded-2xl border border-gray-100 p-4 text-center text-xs text-gray-400 font-medium">
                              Nenhum registro de sincronização ou webhook recebido recentemente.
                          </div>
                      ) : (
                          <div className="max-h-60 overflow-y-auto space-y-2 pr-1">
                              {integrationLogs.map((log: any) => (
                                  <div
                                      key={log.id || `${log.endpoint}-${log.created_at}`}
                                      className="bg-white border border-gray-100 rounded-2xl p-3 flex items-start justify-between gap-3 text-xs"
                                  >
                                      <div className="flex items-start gap-2.5 min-w-0">
                                          <span
                                              className={`px-2 py-0.5 rounded-lg font-black text-[10px] uppercase shrink-0 ${
                                                  log.status === 'SUCCESS'
                                                      ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                                      : 'bg-red-50 text-red-700 border border-red-200'
                                              }`}
                                          >
                                              {log.status === 'SUCCESS' ? 'SUCESSO' : 'ERRO'}
                                          </span>
                                          <div className="min-w-0">
                                              <div className="font-mono font-bold text-gray-800 truncate">
                                                  {log.endpoint}
                                              </div>
                                              {log.error_message && (
                                                  <div className="text-red-600 font-medium mt-0.5 break-words">
                                                      {log.error_message}
                                                  </div>
                                              )}
                                              {log.payload && typeof log.payload === 'object' && log.payload.totalValid !== undefined && (
                                                  <div className="text-gray-500 mt-0.5">
                                                      Processados: {log.payload.totalValid} ({log.payload.insertedCount || 0} novos, {log.payload.updatedCount || 0} atualizados)
                                                  </div>
                                              )}
                                          </div>
                                      </div>
                                      <span className="text-[10px] font-mono text-gray-400 shrink-0">
                                          {log.created_at ? new Date(log.created_at).toLocaleString('pt-BR') : ''}
                                      </span>
                                  </div>
                              ))}
                          </div>
                      )}
                  </div>
              </div>
          </div>

          <div className="border-t border-gray-50 pt-8 mb-8 mt-8">
              <div className="mb-6">
                  <h3 className="text-lg font-black text-gray-900 flex items-center gap-2"><MessageCircle size={20} className="text-brand" /> Envio Automático do Pedido via WhatsApp (Evolution API)</h3>
                  <p className="text-sm text-gray-500">Quando ativado e com o WhatsApp da loja conectado, o resumo do pedido é enviado automaticamente ao cliente após finalizar na Webloja (sem depender do toque na seta verde).</p>
              </div>

              <div className="bg-gray-50/50 p-6 rounded-3xl border border-gray-100 space-y-5">
                  <div className="flex items-center justify-between gap-4">
                      <div>
                          <p className="text-sm font-black text-gray-900">Enviar resumo do pedido automaticamente pelo WhatsApp conectado (Evolution API)</p>
                          <p className="text-xs text-gray-500 mt-1">
                              Se a instância da loja estiver desconectada ou ocorrer qualquer falha, a Webloja volta automaticamente para o envio manual com botão direto ao WhatsApp — nenhum pedido é perdido.
                          </p>
                      </div>
                      <label className="relative inline-flex items-center cursor-pointer shrink-0">
                          <input
                              type="checkbox"
                              className="sr-only peer"
                              checked={Boolean(formData.whatsappAutoSendOrder ?? formData.whatsapp_auto_send_order ?? true)}
                              onChange={(e) => {
                                  const checked = e.target.checked;
                                  setFormData((prev) => ({
                                      ...prev,
                                      whatsappAutoSendOrder: checked,
                                      whatsapp_auto_send_order: checked,
                                  }));
                              }}
                          />
                          <div className="w-14 h-7 bg-gray-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-gray-300 after:border after:rounded-full after:h-6 after:w-6 after:transition-all peer-checked:bg-brand"></div>
                      </label>
                  </div>

                  <div className="pt-4 border-t border-gray-200/70">
                      <label className="block text-[11px] font-black text-gray-500 uppercase tracking-widest mb-2">
                          WhatsApp extra para receber cópia dos pedidos (opcional)
                      </label>
                      <input
                          type="tel"
                          value={formData.orderNotificationWhatsapp ?? formData.order_notification_whatsapp ?? ""}
                          onChange={(e) => {
                              const formatted = formatPhone(e.target.value);
                              setFormData((prev) => ({
                                  ...prev,
                                  orderNotificationWhatsapp: formatted,
                                  order_notification_whatsapp: formatted,
                              }));
                          }}
                          placeholder="Ex: (22) 99999-9999"
                          className="w-full max-w-md bg-white border border-gray-200 rounded-2xl px-4 py-3 text-sm font-bold text-gray-800 outline-none focus:border-brand"
                      />
                      <p className="text-[11px] text-gray-400 mt-1.5 font-medium">
                          Útil caso o balcão ou gerente queira receber uma cópia automática em outro aparelho quando o envio automático estiver ativo.
                      </p>
                  </div>
              </div>
          </div>

          <div className="border-t border-gray-50 pt-8 mb-8 mt-8">
              <div className="mb-6">
                  <h3 className="text-lg font-black text-gray-900 flex items-center gap-2"><BellRing size={20} className="text-brand" /> Alertas Sonoros</h3>
                  <p className="text-sm text-gray-500">Escolha o som de notificação para novos pedidos e ajuste o volume.</p>
              </div>

              <div className="bg-gray-50/50 p-6 rounded-3xl border border-gray-100 flex flex-col md:flex-row gap-8">
                 <div className="flex-1 space-y-4">
                     <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest">Selecione o Som</label>
                     <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                        {[
                          { id: 'classic', name: 'Alarme Curto' },
                          { id: 'digital', name: 'Alerta Duplo' },
                          { id: 'siren', name: 'Campainha' },
                          { id: 'beep', name: 'Sino Digital' },
                        ].map((sound) => (
                           <div key={sound.id} className={`flex items-center justify-between p-3 rounded-2xl border-2 transition-all ${formData.notificationSound === sound.id || (!formData.notificationSound && sound.id === 'classic') ? 'border-brand bg-brand/5' : 'border-gray-200 bg-white hover:border-brand/30'}`}>
                               <label className="flex items-center gap-3 cursor-pointer flex-1">
                                  <input 
                                     type="radio" 
                                     name="notificationSound" 
                                     value={sound.id} 
                                     checked={formData.notificationSound === sound.id || (!formData.notificationSound && sound.id === 'classic')}
                                     onChange={(e) => setFormData({ ...formData, notificationSound: e.target.value })}
                                     className="w-4 h-4 text-brand bg-gray-100 border-gray-300 focus:ring-brand"
                                  />
                                  <span className="text-sm font-bold text-gray-800">{sound.name}</span>
                               </label>
                               <button 
                                  type="button" 
                                  onClick={() => {
                                      void unlockAudio().then(() =>
                                        playTenantOrderAlert({
                                          soundType: sound.id,
                                          volume: formData.notificationVolume ?? 0.5,
                                          bypassMute: true,
                                        })
                                      );
                                  }}
                                  className="p-2 text-gray-400 hover:text-brand hover:bg-brand/10 rounded-xl transition-all"
                                  title="Testar Som"
                               >
                                  <PlayCircle size={20} />
                               </button>
                           </div>
                        ))}
                     </div>

                     <div className="mt-4 border-t border-gray-200 pt-4">
                        <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest block mb-3">Ou Faça Upload do seu Toque</label>
                        {formData.notificationSound && formData.notificationSound.startsWith('http') && !['classic', 'digital', 'siren', 'beep'].includes(formData.notificationSound) ? (
                            <div className="flex items-center justify-between p-4 bg-emerald-50 border border-emerald-200 rounded-2xl">
                                <div className="flex items-center gap-3">
                                    <div className="w-10 h-10 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center">
                                        <BellRing size={18} />
                                    </div>
                                    <div>
                                        <p className="text-sm font-bold text-gray-900">Som Customizado Ativo</p>
                                        <p className="text-xs text-gray-500">Este áudio será reproduzido em novos pedidos.</p>
                                    </div>
                                </div>
                                <div className="flex gap-2">
                                    <button 
                                        type="button" 
                                        onClick={() => {
                                            void unlockAudio().then(() =>
                                              playTenantOrderAlert({
                                                customSoundUrl: formData.notificationSound,
                                                volume: formData.notificationVolume ?? 0.5,
                                                bypassMute: true,
                                              })
                                            );
                                        }}
                                        className="p-2 text-emerald-600 hover:bg-emerald-100 rounded-xl transition-all"
                                        title="Ouvir"
                                    >
                                        <PlayCircle size={20} />
                                    </button>
                                    <button 
                                        type="button" 
                                        onClick={() => setFormData({ ...formData, notificationSound: 'classic' })}
                                        className="p-2 text-red-500 hover:bg-red-50 rounded-xl transition-all text-xs font-bold"
                                    >
                                        Remover
                                    </button>
                                </div>
                            </div>
                        ) : (
                            <div className="relative group">
                                <input 
                                    type="file" 
                                    accept=".mp3,.wav,.ogg,audio/*"
                                    onChange={handleAudioUpload}
                                    disabled={isUploadingAudio}
                                    className="absolute inset-0 w-full h-full opacity-0 cursor-pointer z-10"
                                />
                                <div className={`border-2 border-dashed rounded-2xl p-6 text-center transition-all ${isUploadingAudio ? 'border-brand bg-brand/5' : 'border-gray-200 hover:border-brand hover:bg-brand/5'}`}>
                                    {isUploadingAudio ? (
                                        <div className="flex flex-col items-center gap-2">
                                            <Loader2 size={24} className="text-brand animate-spin" />
                                            <span className="text-xs font-bold text-gray-600">Uploading... {uploadProgress}%</span>
                                            <div className="w-full h-1 bg-gray-200 rounded-full mt-2">
                                                <div className="h-full bg-brand rounded-full transition-all duration-300" style={{ width: `${uploadProgress}%` }}></div>
                                            </div>
                                        </div>
                                    ) : (
                                        <>
                                            <Upload className="mx-auto h-8 w-8 text-gray-400 group-hover:text-brand mb-2 transition-colors" />
                                            <p className="text-sm font-bold text-gray-900">Arraste um áudio ou clique</p>
                                            <p className="text-[10px] text-gray-500 font-bold uppercase tracking-widest mt-1">.MP3, .WAV, .OGG • Máx 2MB</p>
                                        </>
                                    )}
                                </div>
                            </div>
                        )}
                     </div>
                 </div>

                 <div className="w-full md:w-64 space-y-4 flex flex-col justify-center">
                     <label className="text-[11px] font-black text-gray-400 uppercase tracking-widest flex items-center justify-between">
                         <span className="flex items-center gap-2"><Volume2 size={14} /> Volume do Alerta</span>
                         <span className="text-brand">{Math.round((formData.notificationVolume ?? 0.5) * 100)}%</span>
                     </label>
                     <input 
                        type="range" 
                        min="0" 
                        max="1" 
                        step="0.05"
                        value={formData.notificationVolume ?? 0.5}
                        onChange={(e) => setFormData({ ...formData, notificationVolume: parseFloat(e.target.value) })}
                        className="w-full h-2 bg-gray-200 rounded-lg appearance-none cursor-pointer accent-brand"
                     />
                     <p className="text-[10px] text-gray-400 text-center uppercase tracking-wide font-bold">Ajuste o volume do teste</p>
                 </div>
              </div>
          </div>

          {errorMsg && (
              <div className="bg-red-50 text-red-600 px-6 py-4 rounded-2xl flex items-center gap-3 text-sm font-bold animate-in fade-in border border-red-100">
                  <AlertTriangle size={24} className="shrink-0" /> 
                  <div className="flex flex-col">
                      <span>{errorMsg}</span>
                      <span className="text-[10px] uppercase opacity-70 mt-1">Se o erro persistir, contate o suporte.</span>
                  </div>
              </div>
          )}

          <div className="pt-10 border-t border-gray-50 flex flex-col md:flex-row items-center justify-between gap-6">
            <div className={`flex items-center gap-2 text-emerald-600 font-bold transition-all ${showSaved ? 'opacity-100 translate-x-0' : 'opacity-0 -translate-x-4'}`}>
              <CheckCircle size={20} /> Configurações salvas com sucesso!
            </div>
            <button 
              type="submit"
              disabled={loading}
              className="w-full md:w-fit bg-brand text-brand-contrast px-12 py-5 rounded-[2rem] font-black text-lg flex items-center justify-center gap-3 shadow-2xl shadow-brand/20 hover:brightness-110 active:scale-95 transition-all disabled:opacity-50"
            >
              {loading ? <Loader2 className="animate-spin" /> : <><Save size={24} /> Salvar Alterações</>}
            </button>
          </div>
        </form>
      </div>
      )}

        {activeTab === 'materiais_balcao' && (
          <div className="space-y-8 animate-in fade-in duration-300">
            <StoreCounterMaterials tenant={formData} />
          </div>
        )}

        {activeTab === 'pagamentos' && (
          <div className="animate-in fade-in duration-300">
            <PaymentSettings tenantId={config.id} />
          </div>
        )}

        {activeTab === 'entrega' && (
          <form onSubmit={handleSubmit} className="space-y-10 animate-in fade-in">
            <DeliverySettings 
              settings={formData.deliverySettings || { enabled: false, fee: 0, minOrderForFreeDelivery: 0 }}
              onChange={(newSettings) => setFormData({ ...formData, deliverySettings: newSettings })}
            />

            {errorMsg && (
                <div className="bg-red-50 text-red-600 px-6 py-4 rounded-2xl flex items-center gap-3 text-sm font-bold animate-in fade-in border border-red-100">
                    <AlertTriangle size={24} className="shrink-0" /> 
                    <div className="flex flex-col">
                        <span>{errorMsg}</span>
                        <span className="text-[10px] uppercase opacity-70 mt-1">Se o erro persistir, contate o suporte.</span>
                    </div>
                </div>
            )}

            <div className="pt-10 border-t border-gray-50 flex flex-col md:flex-row items-center justify-between gap-6">
              <div className={`flex items-center gap-2 text-emerald-600 font-bold transition-all ${showSaved ? 'opacity-100 translate-x-0' : 'opacity-0 -translate-x-4'}`}>
                <CheckCircle size={20} /> Configurações salvas com sucesso!
              </div>
              <button 
                type="submit"
                disabled={loading}
                className="w-full md:w-fit bg-brand text-brand-contrast px-12 py-5 rounded-[2rem] font-black text-lg flex items-center justify-center gap-3 shadow-2xl shadow-brand/20 hover:brightness-110 active:scale-95 transition-all disabled:opacity-50"
              >
                {loading ? <Loader2 className="animate-spin" /> : <><Save size={24} /> Salvar Alterações</>}
              </button>
            </div>
          </form>
        )}

        {activeTab === 'atendimento' && (
          <div className="animate-in fade-in duration-300">
            {config.isChatEnabled ? (
              <AtendimentoSettings 
                config={formData} 
                onConfigUpdate={async (updated) => {
                  await onConfigUpdate(updated);
                  setFormData(updated);
                }} 
              />
            ) : (
              <UpsellCard
                title="Atendimento Profissional no WhatsApp"
                description="Liberte o potencial da sua equipe com as ferramentas avançadas de chat. Crie etiquetas personalizadas para organizar conversas, respostas rápidas para agilizar o atendimento e uma mensagem automática de boas-vindas com o cardápio da sua farmácia."
                icon={MessageSquare}
                features={[
                  { title: "Mensagem de Boas-Vindas", description: "Envie automaticamente seu catálogo na primeira mensagem.", icon: Bot, iconColor: "text-purple-500" },
                  { title: "Etiquetas e Organização", description: "Classifique clientes por prioridade, financeiro ou status do pedido.", icon: Tags, iconColor: "text-blue-500" },
                  { title: "Respostas Rápidas", description: "Crie atalhos (ex: /pix, /endereco) para textos frequentes.", icon: Zap, iconColor: "text-yellow-500" }
                ]}
              />
            )}
          </div>
        )}

        {activeTab === 'agente_ia' && (
          <div className="animate-in fade-in duration-300">
            <AiAgentSettings 
              config={formData} 
              onConfigUpdate={async (updated) => {
                await onConfigUpdate(updated);
                setFormData(updated);
              }} 
            />
          </div>
        )}
      </div>
      
      {activeTab === 'geral' && (
        <div className="mt-8">
          <ImageMigrationTool tenantId={config.id} />
          <ControlledProductsMigrationTool tenantId={config.id} />
        </div>
      )}
    </div>
  );
};

// ============================================================================
// ATENDIMENTO SETTINGS COMPONENT (LABELS & CANNED RESPONSES CRUD)
// ============================================================================
const AtendimentoSettings: React.FC<{ config: PharmacyConfig; onConfigUpdate: (updated: PharmacyConfig) => void | Promise<void> }> = ({ config, onConfigUpdate }) => {
  const tenantId = config.id;
  const [labels, setLabels] = useState<any[]>([]);
  const [canned, setCanned] = useState<any[]>([]);

  // States for label creation/edit
  const [newLabelName, setNewLabelName] = useState('');
  const [newLabelColor, setNewLabelColor] = useState('#3B82F6');
  const [editingLabelId, setEditingLabelId] = useState<string | null>(null);

  // States for canned response creation/edit
  const [newCannedShortcut, setNewCannedShortcut] = useState('');
  const [newCannedText, setNewCannedText] = useState('');
  const [editingCannedId, setEditingCannedId] = useState<string | null>(null);

  const [loading, setLoading] = useState(false);

  const loadData = async () => {
    try {
      const resL = await fetch(`/api/v1/chat/labels?tenantId=${tenantId}`);
      if (resL.ok) {
        const jL = await resL.json();
        if (jL?.data) setLabels(jL.data);
      }
      const resC = await fetch(`/api/v1/chat/canned-responses?tenantId=${tenantId}`);
      if (resC.ok) {
        const jC = await resC.json();
        if (jC?.data) setCanned(jC.data);
      }
    } catch (e) {
      console.error(e);
    }
  };

  useEffect(() => {
    loadData();
  }, [tenantId]);

  // Label actions
  const handleSaveLabel = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLabelName.trim()) return;
    setLoading(true);
    try {
      const res = await fetch('/api/v1/chat/labels', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingLabelId || undefined,
          tenantId,
          name: newLabelName.trim(),
          color: newLabelColor
        })
      });
      if (res.ok) {
        setNewLabelName('');
        setNewLabelColor('#3B82F6');
        setEditingLabelId(null);
        await loadData();
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteLabel = async (id: string) => {
    if (!confirm("Deseja realmente excluir esta etiqueta? Ela será removida de todas as conversas.")) return;
    try {
      const res = await fetch(`/api/v1/chat/labels/${id}?tenantId=${tenantId}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        await loadData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleEditLabel = (lbl: any) => {
    setEditingLabelId(lbl.id);
    setNewLabelName(lbl.name);
    setNewLabelColor(lbl.color);
  };

  // Canned response actions
  const handleSaveCanned = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newCannedShortcut.trim() || !newCannedText.trim()) return;
    setLoading(true);
    try {
      const res = await fetch('/api/v1/chat/canned-responses', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: editingCannedId || undefined,
          tenantId,
          shortcut: newCannedShortcut.trim().replace(/^\//, ''),
          text: newCannedText.trim()
        })
      });
      if (res.ok) {
        setNewCannedShortcut('');
        setNewCannedText('');
        setEditingCannedId(null);
        await loadData();
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
    }
  };

  const handleDeleteCanned = async (id: string) => {
    if (!confirm("Deseja realmente excluir esta mensagem rápida?")) return;
    try {
      const res = await fetch(`/api/v1/chat/canned-responses/${id}?tenantId=${tenantId}`, {
        method: 'DELETE'
      });
      if (res.ok) {
        await loadData();
      }
    } catch (err) {
      console.error(err);
    }
  };

  const handleEditCanned = (cr: any) => {
    setEditingCannedId(cr.id);
    setNewCannedShortcut(cr.shortcut);
    setNewCannedText(cr.text);
  };

  const presetColors = ['#3B82F6', '#10B981', '#F59E0B', '#EF4444', '#8B5CF6', '#EC4899', '#6B7280', '#14B8A6'];

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
      
      {/* SEÇÃO 0: MENSAGEM AUTOMÁTICA DE BOAS-VINDAS DIÁRIA (COM AUTO-SAVE E BOTÃO SALVAR ALTERAÇÕES) */}
      <div className="lg:col-span-2">
        <WelcomeSettings config={config} onConfigUpdate={onConfigUpdate} />
      </div>

      {/* SEÇÃO 1: GERENCIAMENTO DE ETIQUETAS */}
      <div className="bg-white p-6 rounded-[2rem] border border-gray-100 shadow-sm space-y-6">
        <div>
          <h3 className="font-black text-gray-800 text-lg">Sistema de Etiquetas (Labels / Tags)</h3>
          <p className="text-xs text-gray-400 mt-1">Crie e gerencie as etiquetas coloridas que os atendentes aplicam nas conversas.</p>
        </div>

        <form onSubmit={handleSaveLabel} className="space-y-4 bg-gray-50 p-4 rounded-2xl">
          <p className="text-xs font-bold text-gray-600 uppercase tracking-wide text-gray-700">
            {editingLabelId ? 'Editar Etiqueta' : 'Nova Etiqueta'}
          </p>
          <div className="flex flex-col sm:flex-row gap-3">
            <input
              type="text"
              placeholder="Ex: Urgente, Financeiro, Orçamento..."
              className="flex-1 bg-white border border-gray-300 rounded-xl py-2 px-4 text-sm outline-none focus:border-emerald-500 font-medium text-black"
              value={newLabelName}
              onChange={(e) => setNewLabelName(e.target.value)}
              required
            />
            <div className="flex items-center gap-2">
              <input
                type="color"
                className="w-10 h-10 border border-gray-300 rounded-xl p-1 bg-white cursor-pointer"
                value={newLabelColor}
                onChange={(e) => setNewLabelColor(e.target.value)}
              />
              <button
                type="submit"
                disabled={loading}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-sm py-2 px-6 rounded-xl shadow-md transition-all shrink-0"
              >
                {editingLabelId ? 'Atualizar' : 'Criar'}
              </button>
              {editingLabelId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingLabelId(null);
                    setNewLabelName('');
                    setNewLabelColor('#3B82F6');
                  }}
                  className="bg-gray-200 text-gray-700 font-bold text-xs py-2 px-3 rounded-xl hover:bg-gray-300 shrink-0"
                >
                  Cancelar
                </button>
              )}
            </div>
          </div>
          <div className="flex flex-wrap gap-2 pt-1">
            {presetColors.map(c => (
              <button
                key={c}
                type="button"
                onClick={() => setNewLabelColor(c)}
                className={`w-6 h-6 rounded-full border-2 transition-all ${newLabelColor === c ? 'border-gray-800 scale-110' : 'border-transparent'}`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </form>

        <div className="space-y-2">
          <p className="text-xs font-bold text-gray-600 uppercase tracking-wide px-1 text-gray-700">Etiquetas Cadastradas</p>
          <div className="divide-y divide-gray-100 max-h-80 overflow-y-auto">
            {labels.length === 0 ? (
              <p className="text-gray-400 text-xs py-6 text-center">Nenhuma etiqueta cadastrada.</p>
            ) : (
              labels.map((lbl) => (
                <div key={lbl.id} className="flex items-center justify-between py-2.5 px-1 hover:bg-gray-50 rounded-xl transition-colors">
                  <div className="flex items-center gap-3">
                    <span className="w-3.5 h-3.5 rounded-full shadow-sm" style={{ backgroundColor: lbl.color }} />
                    <span className="text-sm font-bold text-gray-800">{lbl.name}</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={() => handleEditLabel(lbl)}
                      className="text-xs text-indigo-600 hover:underline font-bold px-2 py-1"
                    >
                      Editar
                    </button>
                    <button
                      onClick={() => handleDeleteLabel(lbl.id)}
                      className="text-xs text-red-600 hover:underline font-bold px-2 py-1"
                    >
                      Excluir
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

      {/* SEÇÃO 2: GERENCIAMENTO DE ATALHOS / RESPOSTAS RÁPIDAS */}
      <div className="bg-white p-6 rounded-[2rem] border border-gray-100 shadow-sm space-y-6">
        <div>
          <h3 className="font-black text-gray-800 text-lg">Respostas Rápidas (Canned Responses)</h3>
          <p className="text-xs text-gray-400 mt-1">Crie atalhos para textos longos que seus atendentes usam com frequência digitando '/' no chat.</p>
        </div>

        <form onSubmit={handleSaveCanned} className="space-y-4 bg-gray-50 p-4 rounded-2xl">
          <p className="text-xs font-bold text-gray-600 uppercase tracking-wide text-gray-700">
            {editingCannedId ? 'Editar Resposta Rápida' : 'Nova Resposta Rápida'}
          </p>
          <div className="space-y-3">
            <div className="flex gap-2 items-center">
              <span className="bg-gray-200 border border-gray-300 text-gray-500 rounded-xl py-2 px-3 text-sm font-mono font-bold">/</span>
              <input
                type="text"
                placeholder="atalho (ex: pix, entrega, bomdia)"
                className="flex-1 bg-white border border-gray-300 rounded-xl py-2 px-4 text-sm outline-none focus:border-emerald-500 font-mono font-bold text-black"
                value={newCannedShortcut}
                onChange={(e) => setNewCannedShortcut(e.target.value)}
                required
              />
            </div>
            <textarea
              placeholder="Digite o texto de resposta completo que será colado no chat..."
              rows={3}
              className="w-full bg-white border border-gray-300 rounded-xl py-2.5 px-4 text-sm outline-none focus:border-emerald-500 font-medium text-black"
              value={newCannedText}
              onChange={(e) => setNewCannedText(e.target.value)}
              required
            />
            <div className="flex justify-end gap-2">
              {editingCannedId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingCannedId(null);
                    setNewCannedShortcut('');
                    setNewCannedText('');
                  }}
                  className="bg-gray-200 text-gray-700 font-bold text-xs py-2 px-4 rounded-xl hover:bg-gray-300 transition-all"
                >
                  Cancelar
                </button>
              )}
              <button
                type="submit"
                disabled={loading}
                className="bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs py-2 px-6 rounded-xl shadow-md transition-all"
              >
                {editingCannedId ? 'Atualizar' : 'Criar Resposta'}
              </button>
            </div>
          </div>
        </form>

        <div className="space-y-2">
          <p className="text-xs font-bold text-gray-600 uppercase tracking-wide px-1 text-gray-700">Respostas Cadastradas</p>
          <div className="divide-y divide-gray-100 max-h-72 overflow-y-auto">
            {canned.length === 0 ? (
              <p className="text-gray-400 text-xs py-6 text-center">Nenhuma resposta cadastrada.</p>
            ) : (
              canned.map((cr) => (
                <div key={cr.id} className="py-3 px-1 hover:bg-gray-50 rounded-xl transition-colors space-y-1">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold font-mono text-emerald-600 bg-emerald-50 px-2 py-0.5 rounded">/{cr.shortcut}</span>
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleEditCanned(cr)}
                        className="text-xs text-indigo-600 hover:underline font-bold px-1"
                      >
                        Editar
                      </button>
                      <button
                        onClick={() => handleDeleteCanned(cr.id)}
                        className="text-xs text-red-600 hover:underline font-bold px-1"
                      >
                        Excluir
                      </button>
                    </div>
                  </div>
                  <p className="text-xs text-gray-600 line-clamp-2 pl-1 leading-relaxed">{cr.text}</p>
                </div>
              ))
            )}
          </div>
        </div>
      </div>

    </div>
  );
};