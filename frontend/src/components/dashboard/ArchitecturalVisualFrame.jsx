import miniatureRestaurantImg from '../../assets/illustrations/dashboard/miniature-restaurant.webp';
import restaurantAdministrationImg from '../../assets/illustrations/dashboard/restaurant-administration.webp';
import operationalReadinessImg from '../../assets/illustrations/dashboard/operational-readiness.webp';
import smartserveBrandObjectImg from '../../assets/illustrations/dashboard/smartserve-brand-object.webp';

const BLENDER_ASSETS = {
  restaurant: {
    src: miniatureRestaurantImg,
    width: 1280,
    height: 960,
    alt: '3D architectural cutaway of a modern restaurant dining room with walnut tables, tabletop QR stands, terracotta pendant lamps, and kitchen pass',
    fitClass: 'object-cover',
  },
  administration: {
    src: restaurantAdministrationImg,
    width: 1280,
    height: 960,
    alt: '3D architectural studio tabletop with linen restaurant ledger, miniature venue model, brushed brass stamp, scale ruler, and ceramic pen tray',
    fitClass: 'object-cover',
  },
  readiness: {
    src: operationalReadinessImg,
    width: 1280,
    height: 800,
    alt: '3D modular hospitality readiness platform showing completed venue profile, operational preferences, team collaboration, and extensible QR station bays',
    fitClass: 'object-contain',
  },
  brand: {
    src: smartserveBrandObjectImg,
    width: 1024,
    height: 1024,
    alt: '3D glazed terracotta hospitality cloche and SmartServe geometric emblem monolith on a honed travertine plinth',
    fitClass: 'object-cover',
  },
};

/**
 * Renders SmartServe's original Blender 5.3.1 Cycles-rendered 3D architectural
 * hospitality assets (`design/blender/phase-3/*.blend` -> static bundled WebP).
 * Uses explicit intrinsic width/height for zero layout shift (CLS = 0).
 */
export function ArchitecturalVisualFrame({
  variant = 'restaurant',
  priority = false,
  className = '',
}) {
  const asset = BLENDER_ASSETS[variant] || BLENDER_ASSETS.restaurant;

  return (
    <div
      className={`overflow-hidden rounded-2xl border border-line bg-[#EFECE6] ${className}`}
    >
      <img
        src={asset.src}
        alt={asset.alt}
        width={asset.width}
        height={asset.height}
        loading={priority ? 'eager' : 'lazy'}
        decoding="async"
        className={`h-full w-full ${asset.fitClass}`}
      />
    </div>
  );
}
