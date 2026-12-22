// Error API bersama server retail (status HTTP + pesan Indonesia).
export class PendingOrderApiError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}
