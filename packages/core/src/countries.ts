import type { CountryModule } from '@marie/country-api';

/**
 * The only way the core reaches a country module. Modules are registered at
 * start-up by the application, never imported by the core.
 */
export class CountryRegistry {
  readonly #modules = new Map<string, CountryModule>();

  register(module: CountryModule): void {
    const { code } = module.meta;
    if (this.#modules.has(code)) {
      throw new Error(`A country module for ${code} is already registered.`);
    }
    this.#modules.set(code, module);
  }

  get(code: string): CountryModule {
    const module = this.#modules.get(code);
    if (module === undefined) {
      throw new Error(`No country module registered for ${code}.`);
    }
    return module;
  }

  codes(): readonly string[] {
    return [...this.#modules.keys()].sort();
  }
}
