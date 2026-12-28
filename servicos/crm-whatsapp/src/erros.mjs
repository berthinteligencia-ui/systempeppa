/** Erro que pode ser mostrado a quem chamou. O resto vira "erro interno" e vai para o log. */
export class ErroApi extends Error {
  constructor(status, mensagem, extra) {
    super(mensagem);
    this.status = status;
    this.extra = extra;
  }
}
export const recusar = (mensagem, status = 400, extra) => { throw new ErroApi(status, mensagem, extra); };

export class ErroWhatsapp extends Error {}
/** a conexão caiu: tentar de novo adianta */
export class ErroDesconectado extends ErroWhatsapp {}
/** o número não existe no WhatsApp: tentar de novo não adianta */
export class ErroNumero extends ErroWhatsapp {}
