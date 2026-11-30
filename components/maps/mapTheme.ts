'use client';
/*
 * Tema e estilos escuros oficiais para o Google Maps JavaScript API (Orbi Logística).
 * Suporta detecção em tempo real via MutationObserver (data-theme="dark") e prefers-color-scheme.
 */
import { useEffect, useState } from 'react';

/**
 * Estilos oficiais de Modo Claro (Light Mode) Monocromático para Google Maps Platform (Brand Book Orbi).
 * Fundo off-white suave (#F7F7F5), vias brancas (#FFFFFF) e traçado em destaque Azul Orbi (#2557D6).
 * Mapa limpo: remove totalmente comércios, lojas, pontos de interesse e ícones aleatórios,
 * mantendo somente vias, nomes de ruas, bairros e cidades.
 */
export const GOOGLE_MAPS_LIGHT_STYLE: any[] = [
  // 1. Base e Geometria geral
  { elementType: 'geometry', stylers: [{ color: '#f7f7f5' }] },
  // Remove todos os ícones de estabelecimentos, transportes e pontos aleatórios
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#525252' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#f7f7f5' }, { weight: 2 }] },

  // 2. Oculta 100% de pontos de interesse (lojas, restaurantes, empresas, serviços, etc.)
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  // Mantém apenas a geometria sutil de áreas verdes/parques sem rótulos ou ícones
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'simplified' }, { color: '#eef3eb' }] },

  // 3. Oculta linhas e estações de trânsito/transporte público para evitar poluição visual
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },

  // 4. Divisões Administrativas (Países, Estados, Cidades e Bairros claramente legíveis)
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#e5e5e3' }] },
  { featureType: 'administrative.country', elementType: 'labels.text.fill', stylers: [{ color: '#262626' }] },
  { featureType: 'administrative.province', elementType: 'labels.text.fill', stylers: [{ color: '#404040' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#171717' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.stroke', stylers: [{ color: '#f7f7f5' }, { weight: 2.5 }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels.text.fill', stylers: [{ color: '#525252' }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels.text.stroke', stylers: [{ color: '#f7f7f5' }, { weight: 2 }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },

  // 5. Vias e Nomes de Ruas (Totalmente visíveis e com alto contraste)
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#e5e5e3' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#262626' }] },
  { featureType: 'road', elementType: 'labels.text.stroke', stylers: [{ color: '#ffffff' }, { weight: 2 }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#d4d4d0' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#171717' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.arterial', elementType: 'labels.text.fill', stylers: [{ color: '#262626' }] },
  { featureType: 'road.local', elementType: 'geometry', stylers: [{ color: '#ffffff' }] },
  { featureType: 'road.local', elementType: 'labels.text.fill', stylers: [{ color: '#404040' }] },

  // 6. Hidrografia (Rios, mares, represas)
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#e2e8f0' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#64748b' }] },
  { featureType: 'water', elementType: 'labels.text.stroke', stylers: [{ color: '#e2e8f0' }, { weight: 2 }] }
];

/**
 * Estilos oficiais de Modo Escuro (Dark Mode) para Google Maps Platform.
 * Otimizado para visualização noturna em Preto Carbono (#0A0A0A) de alto contraste.
 * Mapa limpo: remove totalmente comércios, lojas, pontos de interesse e ícones aleatórios,
 * mantendo somente vias, nomes de ruas, bairros e cidades.
 */
export const GOOGLE_MAPS_DARK_STYLE: any[] = [
  // 1. Base e Geometria geral
  { elementType: 'geometry', stylers: [{ color: '#0a0a0a' }] },
  // Remove todos os ícones de estabelecimentos, transportes e pontos aleatórios
  { elementType: 'labels.icon', stylers: [{ visibility: 'off' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0a0a0a' }, { weight: 2 }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#a3a3a3' }] },

  // 2. Oculta 100% de pontos de interesse (lojas, restaurantes, empresas, serviços, etc.)
  { featureType: 'poi', stylers: [{ visibility: 'off' }] },
  // Mantém apenas a geometria sutil de áreas verdes/parques sem rótulos ou ícones
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ visibility: 'simplified' }, { color: '#111914' }] },

  // 3. Oculta linhas e estações de trânsito/transporte público
  { featureType: 'transit', stylers: [{ visibility: 'off' }] },

  // 4. Divisões Administrativas (Países, Estados, Cidades e Bairros claramente legíveis)
  { featureType: 'administrative', elementType: 'geometry.stroke', stylers: [{ color: '#262626' }] },
  { featureType: 'administrative.country', elementType: 'labels.text.fill', stylers: [{ color: '#e5e5e5' }] },
  { featureType: 'administrative.province', elementType: 'labels.text.fill', stylers: [{ color: '#cccccc' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#f5f5f5' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.stroke', stylers: [{ color: '#0a0a0a' }, { weight: 2.5 }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels.text.fill', stylers: [{ color: '#b3b3b3' }] },
  { featureType: 'administrative.neighborhood', elementType: 'labels.text.stroke', stylers: [{ color: '#0a0a0a' }, { weight: 2 }] },
  { featureType: 'administrative.land_parcel', stylers: [{ visibility: 'off' }] },

  // 5. Vias e Nomes de Ruas
  { featureType: 'road', elementType: 'geometry', stylers: [{ color: '#161616' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#242424' }] },
  { featureType: 'road', elementType: 'labels.text.fill', stylers: [{ color: '#a3a3a3' }] },
  { featureType: 'road', elementType: 'labels.text.stroke', stylers: [{ color: '#0a0a0a' }, { weight: 2 }] },
  { featureType: 'road.highway', elementType: 'geometry', stylers: [{ color: '#1f1f1f' }] },
  { featureType: 'road.highway', elementType: 'geometry.stroke', stylers: [{ color: '#2c2c2c' }] },
  { featureType: 'road.highway', elementType: 'labels.text.fill', stylers: [{ color: '#e5e5e5' }] },
  { featureType: 'road.arterial', elementType: 'geometry', stylers: [{ color: '#181818' }] },
  { featureType: 'road.arterial', elementType: 'labels.text.fill', stylers: [{ color: '#cccccc' }] },
  { featureType: 'road.local', elementType: 'geometry', stylers: [{ color: '#141414' }] },
  { featureType: 'road.local', elementType: 'labels.text.fill', stylers: [{ color: '#888888' }] },

  // 6. Hidrografia
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#0d131f' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#475569' }] },
  { featureType: 'water', elementType: 'labels.text.stroke', stylers: [{ color: '#0d131f' }, { weight: 2 }] }
];

/**
 * Hook para monitorar se a aplicação web está no Modo Escuro (Dark Mode).
 * Escuta tanto a mudança do atributo data-theme no <html> quanto o prefers-color-scheme do sistema.
 */
export function useIsDarkMode(): boolean {
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof document === 'undefined') return false;
    const dt = document.documentElement.dataset.theme;
    if (dt === 'dark') return true;
    if (dt === 'light') return false;
    return typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)')?.matches || false;
  });

  useEffect(() => {
    const checkDark = () => {
      const dt = document.documentElement.dataset.theme;
      if (dt === 'dark') return true;
      if (dt === 'light') return false;
      return window.matchMedia?.('(prefers-color-scheme: dark)')?.matches || false;
    };

    setIsDark(checkDark());

    // Observa alterações no atributo data-theme em tempo real (ex.: quando o usuário troca nas Configurações)
    const observer = new MutationObserver(() => {
      setIsDark(checkDark());
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme']
    });

    // Escuta também mudanças automáticas no sistema operacional
    const mql = window.matchMedia?.('(prefers-color-scheme: dark)');
    const handleMql = () => setIsDark(checkDark());
    if (mql) {
      if (mql.addEventListener) {
        mql.addEventListener('change', handleMql);
      } else if ((mql as any).addListener) {
        (mql as any).addListener(handleMql);
      }
    }

    return () => {
      observer.disconnect();
      if (mql) {
        if (mql.removeEventListener) {
          mql.removeEventListener('change', handleMql);
        } else if ((mql as any).removeListener) {
          (mql as any).removeListener(handleMql);
        }
      }
    };
  }, []);

  return isDark;
}
