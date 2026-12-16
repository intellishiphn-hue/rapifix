import { useRef, useState, type ReactNode } from "react";
import { Camera, ImagePlus } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { cn } from "@/lib/cn";

export type PhotoSource = "camera" | "gallery";

/**
 * Dos entradas de archivo ocultas para fotos:
 * - "camera": abre la cámara del celular (capture="environment"). En computadora abre el selector de archivos.
 * - "gallery": abre la galería o los archivos (sin capture). Permite varias a la vez si `multiple`.
 * La compresión y los límites siguen en quien sube (lib/storage.ts uploadImage).
 * Renderice `element` una vez y llame `open()` dentro de un clic del usuario.
 */
export function usePhotoPicker(onFiles: (files: File[], source: PhotoSource) => void) {
  const camera = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null);
  const [multiple, setMultiple] = useState(true);
  const handler = useRef(onFiles);
  handler.current = onFiles;

  const take = (input: HTMLInputElement, source: PhotoSource) => {
    const files = Array.from(input.files ?? []).filter((f) => f.type.startsWith("image/") || f.type === "");
    input.value = "";
    if (files.length) handler.current(files, source);
  };

  const open = (source: PhotoSource, opts: { multiple?: boolean } = {}) => {
    if (source === "gallery") {
      const m = opts.multiple ?? true;
      setMultiple(m);
      // el atributo multiple tiene que estar puesto antes del clic
      if (gallery.current) gallery.current.multiple = m;
      gallery.current?.click();
    } else camera.current?.click();
  };

  const element = (
    <>
      <input ref={camera} type="file" accept="image/*" capture="environment" hidden data-testid="photo-camera-input" onChange={(e) => take(e.currentTarget, "camera")} />
      <input ref={gallery} type="file" accept="image/*" multiple={multiple} hidden data-testid="photo-gallery-input" onChange={(e) => take(e.currentTarget, "gallery")} />
    </>
  );
  return { open, element };
}

/** Botones "Tomar foto" y "Subir de galería" uno al lado del otro. */
export function PhotoSourceButtons({
  onPick, disabled, size = "sm", cameraLabel = "Tomar foto", galleryLabel = "Subir de galería", className, primary = "camera",
}: {
  onPick: (source: PhotoSource) => void;
  disabled?: boolean;
  size?: "sm" | "md";
  cameraLabel?: ReactNode;
  galleryLabel?: ReactNode;
  className?: string;
  primary?: PhotoSource | "none";
}) {
  return (
    <div className={cn("flex flex-wrap gap-2", className)}>
      <Button type="button" size={size} variant={primary === "camera" ? "primary" : "secondary"} icon={<Camera className="h-4 w-4" />} disabled={disabled} onClick={() => onPick("camera")}>{cameraLabel}</Button>
      <Button type="button" size={size} variant={primary === "gallery" ? "primary" : "secondary"} icon={<ImagePlus className="h-4 w-4" />} disabled={disabled} onClick={() => onPick("gallery")}>{galleryLabel}</Button>
    </div>
  );
}

/** Recuadro vacío (ej. un ángulo de las fotos de ingreso) con las dos opciones adentro. */
export function PhotoSlot({ label, onPick, disabled, className }: { label: string; onPick: (source: PhotoSource) => void; disabled?: boolean; className?: string }) {
  return (
    <div className={cn("flex aspect-[4/3] flex-col overflow-hidden rounded-xl border-2 border-dashed border-slate-300 bg-white text-slate-500", disabled && "opacity-50", className)}>
      <button type="button" disabled={disabled} onClick={() => onPick("camera")} className="flex flex-1 flex-col items-center justify-center gap-1 transition hover:bg-brand-50/50 hover:text-brand-700" aria-label={`Tomar foto: ${label}`}>
        <Camera className="h-6 w-6" />
        <span className="text-xs font-semibold">{label}</span>
      </button>
      <div className="grid grid-cols-2 border-t border-dashed border-slate-300 text-[11px] font-semibold">
        <button type="button" disabled={disabled} onClick={() => onPick("camera")} className="flex items-center justify-center gap-1 py-1.5 hover:bg-brand-50 hover:text-brand-700">
          <Camera className="h-3.5 w-3.5" /> Cámara
        </button>
        <button type="button" disabled={disabled} onClick={() => onPick("gallery")} className="flex items-center justify-center gap-1 border-l border-dashed border-slate-300 py-1.5 hover:bg-brand-50 hover:text-brand-700" aria-label={`Subir de galería: ${label}`}>
          <ImagePlus className="h-3.5 w-3.5" /> Galería
        </button>
      </div>
    </div>
  );
}
