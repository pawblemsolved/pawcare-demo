export default {
  fetch(request,env) {
    const path=new URL(request.url).pathname;
    if (path.startsWith('/api/') || path.startsWith('/media/')) return env.PAWMATE_API.fetch(request);
    return env.ASSETS.fetch(request);
  }
};
