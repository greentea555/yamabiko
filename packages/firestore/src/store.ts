export interface Transaction {
  get(path: string): Promise<unknown | null>
  set(path: string, data: Record<string, unknown>, createOnly?: boolean): void
}

export interface TransactionStore {
  run<T>(operation: (transaction: Transaction) => Promise<T>): Promise<T>
}

export interface HttpTransport {
  request(input: {
    url: string
    method: 'GET' | 'POST'
    headers: Record<string, string>
    body?: string
  }): Promise<{ status: number; body: unknown }>
}
