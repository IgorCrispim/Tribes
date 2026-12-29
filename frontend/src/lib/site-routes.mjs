// Fonte única das rotas do site: usada pelo sitemap, pelos metadados, pelos cabeçalhos
// de noindex (next.config.ts) e pela lista de rotas medidas no Analytics.

export const SITE_URL = "https://www.tribeyourself.com.br";
export const PRIVACY_PATH = "/privacidade";

export const PAGES = {
  "/": {
    heading: "Tribes",
    description: "A rede social feita para conectar pessoas pelos mesmos hobbies e organizar encontros reais, presenciais ou online, sem bagunça no chat.",
  },
  "/como-funciona": {
    heading: "É simples encontrar pessoas que curtem o mesmo que você.",
    description: "A Tribes organiza a jornada para que conhecer gente nova e marcar atividades seja leve, claro e acessível.",
  },
  "/explorar": {
    heading: "Explore as tribos.",
    description: "Encontre grupos por interesse e refine sua busca por formato e atividade.",
  },
  "/faq": {
    heading: "Perguntas frequentes.",
    description: "Entenda como a Tribes funciona, para quem foi criada e o que esperar do lançamento.",
  },
  "/sobre": {
    heading: "Menos conversa perdida. Mais experiências compartilhadas.",
    description: "A Tribes nasceu para aproximar pessoas por interesses em comum e transformar comunidades digitais em encontros que acontecem de verdade.",
  },
  "/para-quem": {
    heading: "Feita para quem participa, organiza e recebe.",
    description: "Cada pessoa tem um papel na construção de comunidades mais ativas. A Tribes aproxima esses lados em uma mesma experiência.",
  },
  "/criadores": {
    heading: "Quem criou a Tribes?",
    description: "Um projeto construído para aproximar pessoas, transformar interesses em comunidades e tirar encontros do papel.",
  },
  "/cadastro": {
    heading: "Crie sua conta",
    description: "Informe seu e-mail e enviaremos um link para criar sua senha.",
  },
  [PRIVACY_PATH]: {
    heading: "Política de privacidade",
    description: "Quais dados a Tribes trata, para que servem e com quem são compartilhados.",
  },
};

export const SITEMAP_PATHS = ["/", "/como-funciona", "/explorar", "/faq", "/sobre", "/para-quem", "/criadores", PRIVACY_PATH];

const MEASURABLE_PATHS = new Set([...SITEMAP_PATHS, "/cadastro"]);

/** Igualdade exata de propósito: prefixo liberaria /cadastro/confirmar, que leva token. */
export function isMeasurablePath(pathname) {
  return MEASURABLE_PATHS.has(pathname);
}

/** Rotas privadas, de login e de token. Cada uma vale também para as subrotas. */
export const NOINDEX_PATH_PREFIXES = [
  "/eventos", "/feed", "/membros", "/mensagens", "/minhas-tribos", "/notificacoes", "/perfil",
  "/publicacoes", "/publicar", "/salvos", "/tribos", "/usuarios",
  "/minha-agenda", "/metricas", "/partners",
  "/convite", "/convite-parceiro", "/cadastro/confirmar", "/senha/redefinir", "/esqueci-senha",
  "/ingressos/resgatar", "/entrar", "/qr",
];

export function getPageTitle(path) {
  if (path === "/") return "Tribes";
  return `${PAGES[path].heading.replace(/\.$/, "")} | Tribes`;
}
