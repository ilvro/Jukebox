# Jukebox

> **Regra mãe:** leia [../AGENTS.md](../AGENTS.md) antes de editar ou commitar (regras da plataforma, estilo e limite diário de commits, `desktop:prep`).

- Player de cenas sonoras e efeitos (`sfx`) da plataforma da Mesa.
- `vendor/mesa-core/` é cópia compilada vinda de `../Atlas/mesa-core/`; nunca edite `vendor/` à mão.
- Antes de concluir uma tarefa, rode `npm run typecheck` e `npm test`. O typecheck só olha os arquivos que começam com `// @ts-check` (`jsconfig.json`, `checkJs: false`); módulo novo, extraído ou criado, nasce com essa linha e passa sem erros. Correção de tipo é só JSDoc, nunca mudança de comportamento. `player.js`, `upload-song.js`, `application.js`, `renderer.js` e `server.js` ficam fora.
