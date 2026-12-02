extern void node_module_register(void *);
static int mod;
__attribute__((constructor)) static void init(void) { node_module_register(&mod); }
