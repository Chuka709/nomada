// «3D» товч: газрын гадаргууг товойлгож, тэнгэр нэмж, зургийг хазайлгана. Эх: суурь газрын зургийн багц
// (web/map3d.ts). Хэв маягт `relief-terrain` эх сурвалж хэрэгтэй.
import { t } from '@/i18n/t';
import type { IControl, Map as MlMap, SkySpecification } from 'maplibre-gl';

export const TERRAIN_SOURCE = 'relief-terrain';

const SKY: SkySpecification = {
  'sky-color': '#8fbbe8',
  'sky-horizon-blend': 0.6,
  'horizon-color': '#dfeaf2',
  'horizon-fog-blend': 0.6,
  'fog-color': '#e8edf0',
  'fog-ground-blend': 0.4,
  'atmosphere-blend': 0.5,
};

export function set3D(map: MlMap, on: boolean, exaggeration = 1.5, pitch = 60): boolean {
  if (on) {
    if (!map.getSource(TERRAIN_SOURCE)) return false;
    map.setTerrain({ source: TERRAIN_SOURCE, exaggeration });
    map.setSky(SKY);
    map.easeTo({ pitch: Math.max(map.getPitch(), pitch), duration: 1000 });
  } else {
    map.setTerrain(null);
    map.easeTo({ pitch: 0, duration: 800 });
  }
  return true;
}

export class Map3DControl implements IControl {
  private map: MlMap | undefined;
  private div: HTMLDivElement | undefined;
  private btn: HTMLButtonElement | undefined;
  private on = false;

  onAdd(map: MlMap): HTMLElement {
    this.map = map;
    const div = document.createElement('div');
    div.className = 'maplibregl-ctrl maplibregl-ctrl-group';
    const b = document.createElement('button');
    b.type = 'button';
    b.title = t('3D харагдац асаах / унтраах');
    b.setAttribute('aria-label', b.title);
    b.setAttribute('aria-pressed', 'false');
    b.textContent = '3D';
    b.style.cssText = 'font: bold 12px/29px sans-serif; width: 29px;';
    b.addEventListener('click', () => {
      this.toggle();
    });
    div.appendChild(b);
    this.div = div;
    this.btn = b;
    return div;
  }

  onRemove(): void {
    if (this.on && this.map) set3D(this.map, false);
    this.div?.remove();
    this.map = undefined;
  }

  toggle(): void {
    if (!this.map || !this.btn) return;
    const next = !this.on;
    if (!set3D(this.map, next)) {
      console.warn(`3D: хэв маягт '${TERRAIN_SOURCE}' эх сурвалж алга.`);
      return;
    }
    this.on = next;
    this.btn.style.color = next ? '#1a73e8' : '';
    this.btn.setAttribute('aria-pressed', String(next));
  }
}
