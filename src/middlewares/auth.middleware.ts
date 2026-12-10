import type { FastifyRequest, FastifyReply } from 'fastify';
import { SupabaseClientProvider } from '../database/supabase.client.js';
import { SupabaseUserRepository } from '../repositories/supabase-user.repository.js';
import type { IUserRepository } from '../repositories/interfaces/user.repository.interface.js';
import { UnauthorizedError } from '../errors/unauthorized.error.js';
import { ForbiddenError } from '../errors/forbidden.error.js';
import { AuthService } from '../services/auth.service.js';

export class AuthMiddleware {
  private readonly userRepo: IUserRepository;
  private readonly authService: AuthService;

  constructor(userRepo?: IUserRepository, authService?: AuthService) {
    this.userRepo = userRepo ?? new SupabaseUserRepository();
    this.authService = authService ?? new AuthService(this.userRepo);
  }

  public handle = async (request: FastifyRequest, _reply: FastifyReply): Promise<void> => {
    const authHeader = request.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedError('Missing or invalid Authorization header');
    }

    const token = authHeader.substring(7);
    const client = SupabaseClientProvider.getInstance().getClient();

    const { data, error } = await client.auth.getUser(token);
    if (error || !data.user) {
      throw new UnauthorizedError('Invalid or expired authentication token');
    }

    const profile = await this.userRepo.findById(data.user.id);
    if (!profile) {
      throw new UnauthorizedError('User profile does not exist');
    }

    if (profile.approvalStatus !== 'approved') {
      throw new UnauthorizedError('User account has not been approved');
    }

    if (profile.isDeactivated) {
      const requestPath = request.url.split('?')[0] ?? '';
      if (requestPath.endsWith('/auth/me')) {
        const resolved = await this.authService.resolveDeactivatedAccount(profile);
        request.user = resolved.profile;
        request.reactivated = resolved.reactivated;
        return;
      }
      throw new ForbiddenError(
        'Your account is currently deactivated. Please log in again within 7 days to recover it or contact an administrator.'
      );
    }

    request.user = profile;
  };
}

