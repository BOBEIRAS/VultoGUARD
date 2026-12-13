# Vulto Guard — privacidade e termos de utilização

**Última atualização: 13 de dezembro de 2026**

O Vulto Guard é uma instalação de bot Discord configurada pela equipa do servidor Vulto. Se alojas uma cópia modificada, o operador dessa cópia é responsável pelas respetivas práticas de dados e termos.

## Política de privacidade

### Dados tratados

Para funcionar, o bot guarda localmente a configuração do servidor: IDs do servidor e dos canais armadilha e de registos, ação de moderação, opções ativadas e textos personalizados. Guarda também IDs de utilizadores e datas das ocorrências para contadores e estatísticas.

Quando uma mensagem aciona um canal armadilha, o bot processa o respetivo conteúdo e envia-o para o canal privado de registos configurado, juntamente com o ID do utilizador, a data de criação da conta e, quando disponível, a data de entrada no servidor. O conteúdo não é guardado na base de dados local pelo bot; a mensagem de registo fica sujeita às políticas de armazenamento do Discord e às permissões definidas pela equipa do servidor. A opção de reencaminhamento, se ativada, também envia a mensagem original para esse canal.

O bot não recolhe endereços IP, dados de voz, mensagens privadas ou listas completas de membros. Usa a API do Discord para receber eventos e executar as ações configuradas.

### Armazenamento e conservação

Na configuração Docker predefinida, a base de dados fica no volume local `data`. A equipa que aloja o bot controla o acesso, as cópias de segurança e a eliminação desses dados. Os registos enviados para o Discord são geridos segundo as definições e políticas do Discord.

Remover o bot de um servidor elimina a configuração e os dados associados a esse servidor na base de dados da aplicação. As mensagens já publicadas no Discord não são apagadas automaticamente.

### Direitos e contacto

Para esclarecer ou solicitar a eliminação de dados, contacta a equipa de moderação do servidor Vulto. Para dados mantidos pelo Discord, aplica-se a [política de privacidade do Discord](https://discord.com/privacy).

## Termos de utilização

Ao instalar ou utilizar o Vulto Guard, a equipa do servidor aceita estes termos e é responsável pela configuração e utilização do bot.

O bot monitoriza apenas os canais armadilha selecionados e pode aplicar softban ou banimento permanente a quem publicar neles. A equipa deve manter esses canais claramente identificados, configurar um canal de registos privado e verificar as permissões e a posição do cargo do bot.

Os moderadores são responsáveis por comunicar a finalidade do canal aos membros, rever os registos e corrigir falsos positivos. Não configures canais de conversa comuns como armadilhas nem uses o bot para perseguir membros, contornar moderação ou violar os termos do Discord ou a legislação aplicável.

O Vulto Guard é fornecido “tal como está”. A equipa que o opera deve rever as ações automatizadas e é responsável pelas consequências de uma configuração incorreta. O serviço depende da disponibilidade e das regras da API do Discord.

O código-fonte é distribuído sob a licença GNU AGPL-3.0; consulta `LICENCE` para os termos da licença.
