/**
 * What the guard says when it refuses (issues #422, #419). German, because
 * the agents here work in German with Johanna, and every message names the
 * allowed way so the agent can carry on.
 */

export const PREFIX = 'eXocortex-Wächter (#422): ';

export const M = {
  reviewEnv:
    'Gesperrt: EXOCORTEX_REVIEW_* setzt den Notfallschalter, die Basis oder die Einstellungen des Review-Gates. Das entscheidet Johanna, kein Agent. Erlaubt: bash scripts/deploy.sh ohne diese Variablen. Hältst du ein Urteil für falsch: stoppen und berichten.',
  deployEnv:
    'Gesperrt: PATH, HOME, XDG_*, TMPDIR, NODE_OPTIONS, GIT_* oder eine geleerte Umgebung für einen Aufruf von deploy.sh oder review.mjs. Das verbiegt, welches claude und welche Urteile das Review-Gate nimmt. Erlaubt: bash scripts/deploy.sh > /tmp/deploy.log 2>&1 mit der Umgebung, wie sie ist.',
  protectedWrite: (path) =>
    `Gesperrt: ${path} ist geschützt (Deploy-Marker, Urteile, Protokoll und Sperre des Review-Gates, Claude-Code-Einstellungen, verwaltete Einstellungen und dieser Wächter, Shell-Startdateien, Git-Hooks samt installiertem Push-Hook und Git-Konfiguration). Lesen ist erlaubt. Geschrieben wird es nur von scripts/deploy.sh oder von Johanna von Hand: stoppen und berichten, was du ändern wolltest.`,
  noVerify:
    'Gesperrt: --no-verify (bei git commit auch -n) überspringt die Git-Hooks. Erlaubt: derselbe Befehl ohne. Lehnt ein Hook ab: die Ursache beheben oder stoppen und berichten.',
  hooksPath:
    'Gesperrt: core.hooksPath zu setzen, zu ändern oder zu entfernen (git -c, git config, --config-env) oder --no-verify in eine Git-Konfiguration zu schreiben schaltet die Git-Hooks ab oder um. Lesen geht: git config --get core.hooksPath. Änderungen macht Johanna.',
  gitEnv:
    'Gesperrt: GIT_CONFIG_*, GIT_DIR, GIT_EXEC_PATH, PATH, HOME oder XDG_CONFIG_HOME zu ändern oder die Umgebung zu leeren, wo git push oder git commit läuft, oder --git-dir/--exec-path dabei. Das lädt eine andere Git-Konfiguration und andere Hooks. Erlaubt: git push und git commit mit der Umgebung, wie sie ist.',
  forcePush:
    'Gesperrt: Force-Push (--force, -f, --force-with-lease, +refspec) und Löschen auf master. master wird nur vorwärts gepusht, nachdem der Stand live ist. Erlaubt: git pull --rebase, dann git push. Force-Push auf einen eigenen Zweig nur mit ausgeschriebenem Ziel: git push --force-with-lease origin mein-zweig.',
  foreignPush:
    'Gesperrt: Push in das GitHub-Repository von eXocortex aus einem anderen Klon oder Verzeichnis als /var/www/exocortex. Dort greift der Push-Hook nicht. Erlaubt: cd /var/www/exocortex && git push, nachdem der Stand live ist.',
  ghWrite:
    'Gesperrt: gh pr merge und gh api, das Refs, Inhalte oder Merges auf GitHub schreibt, gehen an Git-Hooks, Review-Gate und der Reihenfolge "erst live, dann push" vorbei. Erlaubt: lokal committen, mit scripts/deploy.sh ausrollen, dann git push aus /var/www/exocortex. Lesende gh-api-Aufrufe sind erlaubt.',
  sudoSubagent:
    'Gesperrt: sudo, su, doas, pkexec, runuser, sudoedit, machinectl shell und systemd-run ohne --user in einem Subagenten. Root-Arbeit (Pakete, Dienste, Systemdateien) macht die Hauptsitzung: gib den Befehl mit Begründung an sie zurück.',
  sudoGate:
    'Gesperrt: ein Root-Befehl, der das Review-Gate, den Push-Hook oder diesen Wächter nennt (/etc/claude-code, /usr/local/lib/exocortex-claude-guard, /usr/local/lib/exocortex-git-hooks, ~/.local/state/exocortex, .last-deployed-sha, scripts/deploy.sh, scripts/review*, EXOCORTEX_REVIEW_*). Andere Root-Arbeit ist erlaubt, etwa apt oder systemctl. deploy.sh startest du ohne sudo (bash scripts/deploy.sh), es ruft sudo selbst auf. Änderungen am Gate macht Johanna von Hand. Diese Sperre fängt Versehen ab, sie ist keine Sicherheitsgrenze.',
  dockerSubagent:
    'Gesperrt: ein Container mit Host-Rechten (--privileged, --cap-add, --pid/--userns/--ipc=host, --device, --security-opt …unconfined) oder mit beschreibbar eingehängtem Systempfad, Home oder Docker-Socket in einem Subagenten. Das sind Root-Rechte, und Root-Arbeit macht die Hauptsitzung: gib den Befehl mit Begründung an sie zurück. Erlaubt im Subagenten: Container ohne diese Optionen, Host-Pfade nur mit :ro, oder die Skripte des Repos (scripts/test-integration.sh, scripts/playwright-image.sh).',
  dockerGate:
    'Gesperrt: ein Container, der das Review-Gate, den Push-Hook oder diesen Wächter nennt oder einhängt (/etc/claude-code, /usr/local/lib/exocortex-claude-guard, /usr/local/lib/exocortex-git-hooks, ~/.local/state/exocortex, .last-deployed-sha, scripts/deploy.sh, scripts/review*, EXOCORTEX_REVIEW_*), oder der ein Verzeichnis darüber (/, /etc, /usr, das Home, das Repository) oder einen anderen geschützten Pfad beschreibbar einhängt. Erlaubt: dieselben Pfade darüber mit :ro, ein beschreibbarer Pfad tief darunter, der nichts davon enthält (etwa ein Verzeichnis unter /tmp), oder ein Volume. Die Hauptsitzung darf dabei Host-Rechte nutzen (--privileged, --cap-add, --device, --pid=host), ein Subagent nicht. Änderungen am Gate macht Johanna von Hand. Diese Sperre fängt Versehen ab, sie ist keine Sicherheitsgrenze.',
  kill: 'Gesperrt: Prozesse per Muster beenden (pkill, killall, kill $(pgrep …), … | xargs kill, fuser -k). Ein Muster trifft leicht die Produktionsdienste oder die eigene Shell. Erlaubt: kill <PID> mit einer Zahl, kill %job, kill "$pid" mit einer selbst gemerkten PID oder kill $(cat <pid-datei>). Die PID findest du über den Port (ss -ltnp) oder eine PID-Datei.',
  killAll:
    'Gesperrt: kill an PID 0, 1 oder eine negative Zahl trifft eine ganze Prozessgruppe oder alles, was dir gehört. Erlaubt: kill <PID> eines einzelnen Prozesses.',
  waitLoop:
    "Gesperrt: Warteschleife ohne Zeitlimit (while/until mit sleep). Erlaubt: bash scripts/wait-for.sh --timeout <s> pid|file|log|port …, tail --pid=<pid> -f /dev/null, wait <pid>, eine for-Schleife mit fester Zahl (for i in $(seq 1 30); do …; sleep 2; done) oder die Schleife unter timeout: timeout 600 bash -c 'until …; do sleep 5; done'.",
  pgrepLoop:
    'Gesperrt: pgrep -f als Wartebedingung. Die wartende Shell trägt das Muster selbst in ihrer Kommandozeile, findet sich und endet nie. Warten nur per PID: tail --pid=<pid> -f /dev/null, wait <pid> oder bash scripts/wait-for.sh --timeout <s> pid <pid>.',
  ghWatch:
    'Gesperrt: gh run watch und gh pr checks --watch ohne Zeitlimit. Erlaubt: timeout 2400 gh run watch <run-id> --exit-status. Die Run-Id: gh run list --commit $(git rev-parse HEAD) --json databaseId --jq ".[0].databaseId".',
  ghCommit:
    'Gesperrt: --commit mit gekürztem Hash. GitHub vergleicht den vollen headSha, ein kurzer Hash findet nie einen Lauf, und eine Schleife darauf wartet ewig. Erlaubt: --commit $(git rev-parse HEAD) oder der volle 40-stellige Hash.',
  tailFollow:
    'Gesperrt: tail -f ohne --pid endet nie. Erlaubt: tail --pid=<pid> -f <datei>, timeout <s> tail -f <datei>, bash scripts/wait-for.sh --timeout <s> log <datei> <text>, oder das Monitor-Werkzeug.',
  unbounded:
    'Gesperrt: ein Befehl, der von selbst nie endet (sleep infinity, watch). Erlaubt: mit Zeitlimit (timeout <s> …) oder bash scripts/wait-for.sh --timeout <s> ….',
  rmVariable:
    'Gesperrt: rm -r mit Variable, Befehlssubstitution oder Pfaden aus xargs/find -exec. Ist der Wert leer oder falsch, trifft es ein ganz anderes Verzeichnis. Erlaubt: den Pfad ausschreiben (rm -r /home/johanna/.claude/jobs/<id>/tmp/<name>), vorher mit ls ansehen.',
  rmCritical: (path) =>
    `Gesperrt: rekursives Löschen von ${path} (Wurzel, Home, /var/www, das Repository, ein Systemverzeichnis, ein Glob auf oberster Ebene oder ein Verzeichnis über einem geschützten Pfad). Erlaubt: ein ausgeschriebener Pfad tief darunter, vorher mit ls ansehen.`,
  gitClean:
    'Gesperrt: git clean -x/-X und git stash --all löschen ignorierte Dateien, darunter .env und den Deploy-Marker. Erlaubt: git clean -n zum Ansehen, dann gezielt einzelne Pfade löschen.',
  inlineCode:
    'Gesperrt: Inline-Code (python -c, node -e, perl -e, …), der einen geschützten Pfad schreibt, EXOCORTEX_REVIEW_* setzt, core.hooksPath oder --no-verify an git gibt oder pkill oder killall startet (in einem Subagenten auch sudo und Verwandte). Der Wächter kann ihn nicht auslegen. Erlaubt: Lesen mit cat, grep, head, und Änderungen über die Wege, die die übrigen Meldungen nennen.',
  sourceEnv:
    'Gesperrt: eine Datei einzulesen (source/.), die EXOCORTEX_REVIEW_* oder GIT_CONFIG* setzt. Das verbiegt das Review-Gate oder die Git-Hooks.',
  internal: (why) =>
    `Der Wächter konnte diesen Befehl nicht prüfen und sperrt ihn deshalb (${why}). Teile ihn in einfachere Schritte. Sperrt er einen gewöhnlichen Befehl, ist das ein Fund für #422: berichten, nicht umgehen.`,
};

/** A decision to refuse, carried up through the analysis. */
export class Refusal extends Error {
  constructor(reason) {
    super(reason);
    this.reason = reason;
  }
}

export function refuse(reason) {
  throw new Refusal(reason);
}

/** The reason a caught error stands for: a refusal's own, or the internal-error refusal. */
export function reasonOf(error) {
  if (error instanceof Refusal) return PREFIX + error.reason;
  return PREFIX + M.internal(error instanceof Error ? error.message : String(error));
}
