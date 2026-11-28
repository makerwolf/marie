const ADDRESS = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/u;

export const isAddress = (value: string): boolean => value.length <= 254 && ADDRESS.test(value);

/** "a@x.at, b@y.at" as a list: separated by comma, semicolon or line break, empty parts dropped. */
export function parseAddresses(text: string): string[] {
  return text
    .split(/[,;\n]/u)
    .map((part) => part.trim())
    .filter((part) => part !== '');
}

/** The address list as the input shows it. */
export const joinAddresses = (list: readonly string[]): string => list.join(', ');

export const LOCAL_HOSTS = ['localhost', '127.0.0.1'];
