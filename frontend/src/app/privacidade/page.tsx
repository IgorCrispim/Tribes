import { PolicySection } from "@/components/tribes/policy-section";
import { PageIntro, PageShell } from "@/components/tribes/page-shell";
import { MINIMUM_AGE } from "@/lib/age-policy";
import { buildPageMetadata } from "@/lib/page-metadata";
import { PAGES } from "@/lib/site-routes.mjs";

export const metadata = buildPageMetadata("/privacidade");

const CONTACT_EMAIL = "igorcrispim1812@gmail.com";

function ContactLink() {
  return <a href={`mailto:${CONTACT_EMAIL}`} className="font-semibold text-primary underline underline-offset-4">{CONTACT_EMAIL}</a>;
}

export default function PrivacyPolicyPage() {
  return (
    <PageShell>
      <PageIntro eyebrow="Privacidade" title={PAGES["/privacidade"].heading} description={PAGES["/privacidade"].description} />
      <div className="mx-auto max-w-3xl space-y-5 px-4 py-14 sm:px-6">
        <PolicySection title="Quem é responsável">
          <p>O responsável pelo tratamento dos dados é Igor Crispim, pessoa física.</p>
          <p>Contato sobre privacidade: <ContactLink /></p>
          <p>A Tribes é destinada a pessoas com {MINIMUM_AGE} anos ou mais.</p>
          <p>Data de vigência: 29 de dezembro de 2026.</p>
        </PolicySection>

        <PolicySection title="Cadastro e acesso">
          <p>Para criar a conta você informa e-mail, nome e senha. A senha não é guardada como texto: guardamos apenas um código derivado dela (scrypt).</p>
          <p>Para manter você conectado usamos o cookie <code>tribes_session</code>, que o JavaScript da página não consegue ler. A sessão acaba após 30 dias sem uso e, no máximo, 90 dias depois do login.</p>
          <p>Links de cadastro valem por 24 horas e os de nova senha por 30 minutos.</p>
          <p>Registramos quando a conta esteve ativa pela última vez e usamos o endereço IP para limitar tentativas em excesso.</p>
        </PolicySection>

        <PolicySection title="O que você publica">
          <p>Guardamos o que você cria: perfil (texto “sobre mim”, cidade e interesses), tribos, participações, publicações, eventos e locais, presenças, comentários, curtidas, enquetes, itens salvos, convites e mensagens.</p>
          <p>Quando você convida alguém por e-mail, guardamos o e-mail da pessoa convidada.</p>
          <p>Fotos de perfil e de publicações ficam em armazenamento privado. Nas fotos novas, removemos os metadados, incluindo a localização (GPS).</p>
          <p>Algumas preferências, como tema e favoritos, ficam salvas somente no seu navegador.</p>
        </PolicySection>

        <PolicySection title="Para que usamos e com qual base legal">
          <p>Bases da Lei Geral de Proteção de Dados (LGPD, art. 7º):</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>Execução de contrato: criar e manter sua conta e mostrar o conteúdo que você publica.</li>
            <li>Consentimento: medir visitas com o Google Analytics.</li>
            <li>Legítimo interesse: proteger a plataforma contra abusos, medir o uso com a medição própria e enviar os convites pedidos por usuários e empresas parceiras.</li>
          </ul>
        </PolicySection>

        <PolicySection title="Por quanto tempo guardamos">
          <ul className="list-disc space-y-1 pl-5">
            <li>Mensagens do chat das tribos: apagadas depois de 7 dias.</li>
            <li>Registro dos e-mails já processados: os com mais de 30 dias são apagados quando o servidor é reiniciado.</li>
            <li>Conta, perfil, tribos, publicações, eventos, comentários e mensagens diretas: não há prazo automático de exclusão.</li>
          </ul>
          <p>Enquanto participa de uma tribo, você pode excluir nela suas publicações, seus comentários e suas mensagens no chat. Ao excluir uma publicação, os comentários e as curtidas dela também são apagados. Se quiser apagar algo, faça isso antes de sair: ao sair, o que você publicou continua lá. Quem modera pode excluir a tribo, junto com o que foi publicado nela, e a tribo também é apagada quando a última pessoa sai. O app não tem opção para excluir mensagens diretas.</p>
          <p>Ao remover ou trocar uma foto, tentamos apagá-la do armazenamento; fotos antigas podem manter uma cópia no banco de dados.</p>
          <p>O app ainda não tem um botão para excluir a conta. Peça a exclusão por e-mail. Ao atender, apagamos seus dados de cadastro e de perfil; o que você publicou nas tribos pode continuar, sem identificar você, a menos que peça para apagar também.</p>
        </PolicySection>

        <PolicySection title="Mapas e cidades">
          <p>Na busca de locais e nos mapas de eventos, seu navegador se comunica diretamente com a Geoapify, que recebe o texto digitado, a área do mapa consultada e o seu endereço IP.</p>
          <p>Ao escolher a cidade no perfil ou ao criar uma tribo, seu navegador busca a lista de cidades diretamente no IBGE, que recebe o seu endereço IP.</p>
        </PolicySection>

        <PolicySection title="Medição própria da Tribes">
          <p>A Tribes registra visitas à página inicial, ao catálogo e ao cadastro, o clique para começar, o interesse escolhido no catálogo e o início e a conclusão do cadastro.</p>
          <p>Para isso usa o cookie <code>tribes_analytics</code>, um identificador aleatório que dura 24 horas. Se você concluir o cadastro, essa visita passa a ficar ligada à sua conta. O painel mostra apenas totais.</p>
          <p>Os registros são apagados após 100 dias sem atividade daquela visita. Essa medição funciona independentemente da escolha sobre o Google Analytics.</p>
        </PolicySection>

        <PolicySection title="Google Analytics">
          <p>Usado somente se você aceitar, e apenas nas páginas públicas e no início do cadastro. Enviamos o endereço da página (sem parâmetros), o título e a página anterior. O Google também recebe o tempo de permanência e dados técnicos do navegador, e usa cookies iniciados por <code>_ga</code>.</p>
          <p>Não enviamos ao Google seu nome, seu e-mail nem outros dados do cadastro. Os sinais do Google e a personalização de anúncios ficam desativados.</p>
          <p>Você pode mudar sua escolha em “Preferências de cookies”, no rodapé. Ao recusar depois de ter aceitado, a página é recarregada, a coleta para e os cookies <code>_ga</code> são apagados.</p>
          <p>O Google Analytics guarda os dados de cada visita por 2 meses e os dados ligados ao identificador do visitante por até 14 meses depois da última visita. Relatórios com totais, sem identificar pessoas, podem ficar por mais tempo.</p>
        </PolicySection>

        <PolicySection title="Com quem os dados são compartilhados">
          <ul className="list-disc space-y-1 pl-5">
            <li>Vercel: hospedagem do site.</li>
            <li>Render: hospedagem da API.</li>
            <li>Neon: banco de dados (PostgreSQL).</li>
            <li>Cloudflare R2: armazenamento das fotos.</li>
            <li>Resend: envio dos e-mails de cadastro, senha, convites e parceiros.</li>
            <li>Geoapify: mapas e busca de locais.</li>
            <li>IBGE: lista de cidades.</li>
            <li>Google: Google Analytics, se você aceitar.</li>
          </ul>
          <p>Esses provedores podem tratar dados fora do Brasil.</p>
          <p>Empresas parceiras podem informar o e-mail de participantes e moderadores para convidá-los. A criação de tribo ou a participação por parceiro depende de confirmação na conta da própria pessoa. Se um moderador designar você como organizador para um parceiro, ele recebe um identificador da sua conta, sem nome nem e-mail. Registros individuais de participantes de eventos de parceiros são removidos 90 dias após o encerramento do evento; um código irreversível dos segredos de resgate é mantido por tempo indeterminado, sem ligação com o participante, para impedir reutilização.</p>
        </PolicySection>

        <PolicySection title="Seus direitos">
          <p>Pela LGPD (art. 18), você pode pedir:</p>
          <ul className="list-disc space-y-1 pl-5">
            <li>a confirmação de que tratamos seus dados e o acesso a eles;</li>
            <li>a correção de dados incompletos, errados ou desatualizados;</li>
            <li>a anonimização, o bloqueio ou a eliminação de dados desnecessários ou tratados fora da lei;</li>
            <li>a portabilidade dos dados;</li>
            <li>a eliminação dos dados tratados com o seu consentimento;</li>
            <li>informação sobre com quem compartilhamos os dados;</li>
            <li>informação sobre a opção de não consentir e o que acontece nesse caso;</li>
            <li>a revogação do consentimento.</li>
          </ul>
          <p>Você também pode se opor a um tratamento feito por legítimo interesse que descumpra a lei e reclamar à Autoridade Nacional de Proteção de Dados (ANPD).</p>
          <p>Para exercer esses direitos, escreva para <ContactLink />.</p>
        </PolicySection>
      </div>
    </PageShell>
  );
}
