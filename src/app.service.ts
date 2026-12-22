
import { Injectable } from '@nestjs/common';

/**
 * Provides application-level health and welcome information.
 */
@Injectable()
export class AppService {
  private readonly appName = 'Stellar Uzima Backend API';
  private readonly appVersion = '1.0.0';

  private readonly appDescription =
    'Healthcare & Financial Inclusion through Blockchain for African Communities';

  private readonly documentationPath = '/api/docs';

  /**
   * Returns the current application health status.
   */
  getHealth(): {
    status: string;
    timestamp: string;
    uptime: number;
  } {
    return {
      status: 'healthy',
      timestamp: new Date().toISOString(),
      uptime: process.uptime(),
    };
  }

  /**
   * Returns application welcome and documentation information.
   */
  getWelcome(): {
    name: string;
    version: string;
    description: string;
    docs: string;
  } {
    return {
      name: this.appName,
      version: this.appVersion,
      description: this.appDescription,
      docs: this.documentationPath,
    };
  }
}
