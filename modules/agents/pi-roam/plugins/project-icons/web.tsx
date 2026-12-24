import { Button, Input } from "@earendil-works/elanor-react";
import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { Project } from "@earendil-works/pi-roam/v1/coding";
import { Components, componentOf, ImageIcon, pageHold, useSheet, SheetFrame, slotOf, useAction, useHost, useMessages } from "@earendil-works/pi-roam/v1/web";
import { CodingRailRows, CodingScreenTitle } from "@earendil-works/pi-roam/v1/web/coding";
import { ProjectLine, ProjectLogo, type Target } from "./contract.web.ts";
import { useEffect, useRef, useState } from "react";
import { icons, parseIcon } from "./icons.ts";
import { thumbnail } from "./images.ts";
import { detected, Logo, useChoice } from "./logo.tsx";
import { messages, projectIcons } from "./plugin.ts";
import { ProjectIcon, ScreenTitle, Surfaces } from "./surfaces.tsx";
import styles from "./icons.module.css";

function Picker({target, onClose}: {target: Target; onClose: () => void}) {
  const { t } = useMessages(messages);
  const host = useHost();
  const hold = useChoice(target.workspace);
  const held = hold.kind === "ready" ? hold.held : undefined;
  const saved = held?.data.choice.icon;
  const action = useAction(held);
  const [draft, setDraft] = useState("");
  const [error, setError] = useState("");
  const [reading, setReading] = useState(false);
  const busy = reading || action.pending || !held;
  const input = useRef<HTMLInputElement>(null);
  const custom = parseIcon(draft);
  const invalid = draft.trim() !== "" && !custom;
  async function choose(icon: string | null) {
    if (!input.current?.isConnected || !held) return;
    setError("");
    const result = await action.run(ctx => held.plain.save({ icon, importing: false }, ctx));
    if (result.kind === "failed") setError(t("notSaved"));
    if (result.kind !== "done") return;
    if (icon === null) slotOf(host, detected, target.workspace).remove();
    onClose();
  }
  async function upload(file: File) {
    setReading(true); setError("");
    try { void choose(await thumbnail(file, file.name)); }
    catch { setError(t("badImage")); }
    finally { setReading(false); }
  }
  return (
    <SheetFrame title={t("title", target.name)} onClose={onClose}>
      <div className={styles.body}>
        <div className={styles.options}>
          <Logo target={target} preview={custom} className={styles.preview} />
          <Button hierarchy="secondary" disabled={busy} iconStart={<ImageIcon />} onClick={() => input.current?.click()}>
            {reading ? t("uploading") : t("image")}
          </Button>
          <input ref={input} hidden type="file" accept=".svg,.png,image/svg+xml,image/png" onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = "";
            if (file) void upload(file);
          }} />
          <span className={styles.note}>SVG, PNG · 2 MB</span>
        </div>
        <form className={styles.custom} onSubmit={event => {
          event.preventDefault();
          if (custom && !busy) choose(custom);
        }}>
          <Input aria-label={t("custom")} placeholder={t("custom")} autoComplete="off"
            value={draft} onValueChange={setDraft} aria-invalid={invalid} />
          <Button type="submit" disabled={busy || !custom}>{t("use")}</Button>
        </form>
        {(invalid || error) && <span role="alert" className={styles.note}>{invalid ? t("invalid") : error}</span>}
        <div className={styles.grid}>
          {icons.map(icon => (
            <button type="button" key={icon} disabled={busy} aria-pressed={icon === saved}
              className={styles.option} onClick={() => choose(icon)}>{icon}</button>
          ))}
        </div>
        <div className={styles.footer}>
          <span className={styles.note}>{hold.kind === "failed" || hold.kind === "unavailable" ? t("notSaved") : t("synced")}</span>
          <Button hierarchy="tertiary" disabled={busy} onClick={() => choose(null)}>{t("reset")}</Button>
        </div>
      </div>
    </SheetFrame>
  );
}
export default defineFacet((_host, self) => {
  self.contribute(Translations, messages.translations);
  self.contribute(Components, [
    componentOf(ProjectLogo, Logo),
    componentOf(CodingScreenTitle, ScreenTitle, { replaces: true }),
  ]);
  pageHold(self, Surfaces);
  let edit: ((target: Target) => void) | undefined;
  pageHold(self, function PickerHost() {
    const [target, setTarget] = useState<Target>();
    const sheet = useSheet();
    const { open } = sheet;
    useEffect(() => {
      edit = value => {
        setTarget(value);
        open("icon", { ended: () => setTarget(undefined) });
      };
      return () => { edit = undefined; };
    }, [open]);
    return target && sheet.isOpen("icon") ? <Picker key={target.workspace} target={target} onClose={sheet.close} /> : null;
  });
  self.contribute(CodingRailRows, [{
    kind: Project.name,
    icon: ProjectIcon,
    // Coding accepts only one look per kind. Other plugins can fill the optional end slot.
    line: ProjectLine,
    actions: [{
      id: projectIcons.id("change"),
      title: messages.message("change"),
      icon: ImageIcon,
      order: 31,
      async run({ workspace, name }) {
        // Let the menu close first; on a phone it's a sheet itself.
        requestAnimationFrame(() => edit?.({ workspace, name }));
      },
    }],
  }]);
});
