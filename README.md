# Contador de Monster

App Android e web para registrar uma lata por vez pela câmera e acompanhar o ranking mensal do setor. O mês segue o horário de Brasília. Se houver empate no maior total, o primeiro lugar é compartilhado.

## Android

Instale o APK de teste em um Android 9 ou posterior com o Android System WebView atualizado. Abra **Registrar lata**, conceda permissão para a câmera, enquadre o rótulo e tire a foto. Confira a variante identificada antes de confirmar. Se a identificação for inconclusiva, tire outra foto. O APK abre a câmera dentro do app e processa a captura em memória.

O APK de teste usa dados fictícios e armazena os registros no aparelho. O formulário pode ser testado com `demo@monster.app` e a senha `Monster123`. Para compilar com um placar compartilhado, configure o Supabase e depois gere outro APK.

A compilação usa JDK 17 ou posterior, Gradle 8.9, Android SDK Platform 35, Build Tools 35.0.0 e um keystore de assinatura. Defina `ANDROID_SDK_ROOT` e `MONSTER_KEYSTORE`. Se o alias do certificado for diferente de `contadordemonster`, defina `MONSTER_KEY_ALIAS`. Execute `./android/build.sh /caminho/absoluto/contador-de-monster.apk`. Mantenha a mesma chave nas atualizações destinadas à mesma instalação. O APK de teste tem uma assinatura de teste separada.

## Navegador

Sirva a pasta com `python3 -m http.server 3000` para testar em `http://localhost:3000`. Use HTTPS quando abrir o app em outro aparelho para que o navegador conceda acesso à câmera.

## Reconhecimento

No Android e no navegador, ZXing lê códigos EAN-13 e UPC-A, consultados em uma tabela local de embalagens. O APK usa ML Kit para ler o rótulo e recorre ao Tesseract se o nome continuar inconclusivo. No navegador, o Tesseract lê o quadro e as faixas do rótulo. O MobileNet V1 compara a imagem com as referências do catálogo quando o texto não identifica a variante. O app processa a foto em memória. Apenas o registro da variante, da conta e do horário vai para o placar.

- [Referências de embalagem e marca da Monster Energy](https://www.monsterenergy.com/pt-br/energy-drinks/)
- [Códigos nas fichas da Pipeline Punch](https://www.zaffari.com.br/energetico-monster-energy-juice-pipeline-punch-lata-473ml-1112461/p), [Ultra White](https://www.zaffari.com.br/energetico-monster-energy-ultra-sem-acucar-lata-473ml-1049216/p) e [Strawberry Dreams](https://www.bistek.com.br/energetico-monster-473ml-ultstrawberry-4001531/p)
- [ML Kit Text Recognition](https://developers.google.com/ml-kit/vision/text-recognition/v2/android)
- [MobileNet V1 para TensorFlow.js](https://storage.googleapis.com/tfjs-models/tfjs/mobilenet_v1_0.50_224/model.json)
- [TensorFlow.js](https://github.com/tensorflow/tfjs) e [Tesseract.js](https://github.com/naptha/tesseract.js)

## Placar compartilhado

1. Em um projeto Supabase, execute `schema.sql` pelo SQL Editor e desative cadastros públicos nas configurações do Supabase Auth. Se já usava o schema anterior, execute somente `upgrade-catalog-br.sql`.
2. Em Authentication, crie cada usuário com e-mail confirmado e senha inicial individual. Cadastre o UUID retornado pelo Auth e o nome de exibição em `public.sector_members`. Para desligar o acesso de alguém e manter seus registros históricos, marque `active = false`.
3. Preencha `config.js` com a URL do projeto e a chave pública publishable ou anon. O banco aplica as permissões por usuário.
4. Gere o APK com essa configuração. Para a versão web, publique também os arquivos HTML, CSS e JS, `assets` e `vendor` em hospedagem estática HTTPS.

O app atende um setor por projeto Supabase. A abertura de uma nova variante requer atualizar o catálogo da interface, suas referências visuais e a validação do banco.


## Painel compartilhado no Render

O banco e o login podem ficar no Supabase, e o painel pode ser um Static Site no Render. Todos os membros ativos podem acessar as métricas pelo mesmo login, na web e no APK configurado para o projeto.

Aplique `sector-metrics.sql` depois de `schema.sql` ou sobre o banco já configurado. Configure a URL e a chave pública do Supabase em `config.js`. No Render, conecte o repositório e use o diretório `dist` para publicar. Se o app estiver em uma subpasta do repositório, defina essa pasta como Root Directory. No Render, defina `SUPABASE_URL` e `SUPABASE_PUBLISHABLE_KEY`. A compilação exige a configuração de login. Use este Build Command:

```sh
node build-web.mjs
```

Para que o APK veja o mesmo placar, compile-o após configurar o mesmo projeto Supabase. Registros da demonstração permanecem locais.

## Conta e administração

Aplique `sector-account.sql` no SQL Editor do Supabase. Libere o administrador alterando `is_admin` para `true` na linha correspondente de `sector_members`. A migração mantém as contas existentes como membros comuns. Uma pessoa cadastrada no Auth só entra se tiver um perfil ativo em `sector_members`.

Publique `supabase/functions/create-sector-user/index.ts` como Edge Function `create-sector-user`. A configuração do CLI está em `supabase/config.toml`. Se publicar pelo painel, desative a verificação JWT legada da função. O código valida o token com Supabase Auth e verifica a permissão de administrador no banco antes de criar qualquer conta. A chave de serviço usada pela função vem do ambiente do Supabase.

Na área **Minha conta**, os membros podem trocar a senha e a foto. O administrador também pode criar contas comuns com senha inicial. A foto redimensionada fica na tabela de membros, e cada pessoa pode alterar a própria foto. Aplique `sector-ranking-avatars.sql` depois de `sector-account.sql` para que membros ativos possam ver as fotos dos demais membros ativos no ranking.
