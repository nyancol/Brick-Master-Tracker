import { t } from "@/hooks/use-translation";

const REPO_URL = "https://github.com/nyancol/Brick-Master-Tracker";

/**
 * Version + repository colophon: the scribe's note at the foot of the page.
 * `__APP_VERSION__` is frozen from package.json at build time (vite.config.ts).
 */
export default function VersionColophon() {
  return (
    <p className="font-mono text-xs opacity-80">
      <span>{__APP_VERSION__}</span>
      {" · "}
      <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="footer-link">
        {t("footer.source")}
      </a>
    </p>
  );
}
