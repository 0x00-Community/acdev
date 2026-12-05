export class Pkgs {
  static readonly BASE = 'https://dl.0x00.community'
  static readonly ACDEV = `${Pkgs.BASE}/agentcomputer/acdev`

  static readonly NOT_IN_SCRIPTS: readonly (readonly [string, string])[] = [
    ['.acdev', 'names an ~/.acdev install'], ['SHA256SUMS', 'checks release archives'], ['.tar.', 'unpacks an archive'],
  ]

  static scriptProblems(sh: string, ps1: string): string[] {
    const problems: string[] = []
    for (const [file, text] of [['install.sh', sh], ['install.ps1', ps1]] as const) {
      if (!/npm(?:\.cmd)? install -g/.test(text)) problems.push(`${file}: does not install acde with npm install -g`)
      for (const [mark, what] of Pkgs.NOT_IN_SCRIPTS)
        if (text.includes(mark)) problems.push(`${file}: ${what} (${mark}); the installers only install the npm package acde`)
    }
    return problems
  }
}
