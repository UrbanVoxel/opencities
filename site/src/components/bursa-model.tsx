"use client";
import { useEffect, useMemo, useState } from "react";
import type { CityView } from "opencities/engine";
import { useText } from "./text";
import { bursa } from "@/lib/bursa";

export function BursaModel({ city }: { city: CityView }) {
  const { t } = useText();
  const [enabled, setEnabled] = useState(() => new URLSearchParams(location.search).get("model") === "full");
  const [model, setModel] = useState<Awaited<ReturnType<typeof bursa>>>();
  const [status, setStatus] = useState({ tile: 1, pending: 0, failed: false });
  const [attempt, setAttempt] = useState(0);
  const choices = useMemo(() => model?.tiles.map((_, i) =>
    <option className="bg-white text-black" key={i} value={i+1}>{i+1} / {model.tiles.length}</option>
  ), [model]);
  useEffect(() => {
    if (!enabled) return;
    const abort = new AbortController();
    const { goal } = city.gaze();
    let mounted = false;
    bursa(city.place.center, abort.signal, setStatus).then(surface => {
      if (abort.signal.aborted) return surface.layer.dispose();
      city.setSurface(surface.layer);
      mounted = true;
      setModel(surface);
      const id = Number(new URLSearchParams(location.search).get("tile"));
      const tile = surface.tiles[id - 1];
      if (tile) city.setCamera(surface.target(tile));
    }).catch(() => { if (!abort.signal.aborted) setStatus(s => ({ ...s, failed: true })); });
    return () => {
      abort.abort();
      if (mounted) {
        city.setSurface();
        city.setCamera({ at: goal.at, distance: goal.distance, facing: -goal.angle * 180 / Math.PI, rise: goal.rise });
      }
    };
  }, [city, enabled, attempt]);
  const jump = (i: number) => {
    const tile = model?.tiles[i - 1];
    if (model && tile) city.setCamera(model.target(tile));
  };
  return <div className="absolute top-26 left-3 z-10 flex flex-col items-start gap-1.5 lg:top-36">
    <div className="glass flex items-center rounded-lg text-sm font-semibold">
      <button type="button" aria-pressed={enabled} className="flex min-h-10 items-center gap-2 rounded-lg px-3 aria-pressed:bg-[#1d6b4c] aria-pressed:text-white"
        onClick={() => { setStatus({ tile: 1, failed: false, pending: 0 }); setModel(undefined); setEnabled(!enabled); }}>
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><path d="m12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5"/></svg>
        {enabled ? "GLB" : "435 GLB"}
      </button>
      {enabled && model && <>
        <select className="min-h-10 cursor-pointer px-1 tabular-nums" value={status.tile} aria-label="Bursa GLB" onChange={e => jump(Number(e.target.value))}>
          {choices}
        </select>
        <button type="button" title={t("tool.out")} aria-label={t("tool.out")} className="grid size-10 place-items-center" onClick={() => city.setCamera({ at: model.coords(5500, -2000), distance: 36500, facing: 0, rise: 1.44 })}>
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden><path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/></svg>
        </button>
      </>}
    </div>
    {enabled && <div className="glass rounded-md px-2 py-1 text-xs">
      {status.failed ? <button onClick={() => {
        if (model) { model.retry(); city.zoom(1); }
        else { setStatus({ ...status, failed: false }); setAttempt(n => n+1); }
      }}>{t("map.tilesFailed")} <u>{t("map.retry")}</u></button> : !model || status.pending ? <span role="status">{t("map.loading", { place: "Bursa" })}</span> :
      <span className="flex flex-wrap gap-x-1">
        <a href="https://github.com/UrbanVoxel/opencities/tree/bursa-model" target="_blank" rel="noreferrer">UrbanVoxel ↗</a>
        <span>· © <a href="https://docs.overturemaps.org/attribution/" target="_blank" rel="noreferrer">Overture Maps Foundation ↗</a> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">OSM ↗</a></span>
      </span>}
    </div>}
  </div>;
}
