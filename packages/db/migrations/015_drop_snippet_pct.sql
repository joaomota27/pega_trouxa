-- 015: o percentual do snippet passou a ser o de alocação (allocation.globalPct). A chave antiga não existe mais.
delete from settings where key = 'snippetPct';
